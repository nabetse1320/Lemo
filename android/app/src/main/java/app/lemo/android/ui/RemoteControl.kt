package app.lemo.android.ui

import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import app.lemo.android.data.LemoRepository
import app.lemo.android.net.LemoException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** Estado de la pantalla remota del portátil en el móvil. */
data class RemoteUi(
    /** Última captura y su tamaño en píxeles (las coordenadas de los toques van en este espacio). */
    val frame: ImageBitmap? = null,
    val width: Int = 0,
    val height: Int = 0,
    /** Hora (reloj del móvil) de la última captura buena. */
    val frameAt: Long = 0L,
    /** Error en español si no llegan capturas (pantalla desactivada, sin conexión…). */
    val error: String? = null,
    /** Una acción (clic, escribir…) en curso. */
    val acting: Boolean = false,
    /** Conversación desde la que se abrió (para «Ya terminé» si hay una petición de ayuda). */
    val sessionId: String? = null,
)

/**
 * Control remoto ligero: pide capturas al portátil seguidas mientras la pantalla está a la vista y
 * envía clics, teclas y texto con las mismas acciones de pantalla que usa Lemo. El texto tecleado
 * (contraseñas incluidas) solo viaja al portátil; nunca se guarda ni se registra.
 */
class RemoteControl(
    private val scope: CoroutineScope,
    private val repo: LemoRepository,
    private val toast: (String) -> Unit,
) {
    private val _ui = MutableStateFlow(RemoteUi())
    val ui: StateFlow<RemoteUi> = _ui.asStateFlow()

    private var loop: Job? = null
    /** Pide una captura ya (tras un clic) sin esperar a la pausa entre capturas. */
    private val refreshNow = Channel<Unit>(Channel.CONFLATED)
    /** Capturas y acciones de una en una: así cada clic va sobre la geometría de la última captura. */
    private val lock = Mutex()

    fun reset(sessionId: String?) {
        _ui.value = RemoteUi(sessionId = sessionId)
    }

    /** La pantalla está a la vista (true) o en segundo plano / cerrada (false). */
    fun setVisible(visible: Boolean) {
        if (!visible) {
            loop?.cancel()
            loop = null
            return
        }
        if (loop?.isActive == true) return
        loop = scope.launch {
            while (true) {
                val ok = capture()
                // Rápido mientras va bien; más despacio si falla (portátil apagado, pantalla desactivada…).
                withTimeoutOrNull(if (ok) FRAME_PAUSE_MS else RETRY_PAUSE_MS) { refreshNow.receive() }
            }
        }
    }

    private suspend fun capture(): Boolean = lock.withLock {
        try {
            val res = repo.screenAction("screenshot")
            val image = res.image ?: throw LemoException("El portátil no envió la imagen.")
            val bitmap = withContext(Dispatchers.Default) {
                val bytes = Base64.decode(image.data, Base64.DEFAULT)
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
            } ?: throw LemoException("No se pudo leer la imagen del portátil.")
            _ui.update {
                it.copy(
                    frame = bitmap,
                    width = image.width.takeIf { w -> w > 0 } ?: bitmap.width,
                    height = image.height.takeIf { h -> h > 0 } ?: bitmap.height,
                    frameAt = System.currentTimeMillis(),
                    error = null,
                )
            }
            true
        } catch (e: LemoException) {
            _ui.update { it.copy(error = e.message ?: "No se pudo ver la pantalla del portátil.") }
            false
        }
    }

    private fun act(name: String, input: JsonObject, delayAfterMs: Long = 250) {
        scope.launch {
            _ui.update { it.copy(acting = true) }
            try {
                lock.withLock { repo.screenAction(name, input) }
                // Un momento para que la página reaccione antes de la siguiente captura.
                delay(delayAfterMs)
                refreshNow.trySend(Unit)
            } catch (e: LemoException) {
                toast(e.message ?: "No se pudo hacer eso en el portátil.")
            } finally {
                _ui.update { it.copy(acting = false) }
            }
        }
    }

    private fun at(x: Int, y: Int): JsonObject = buildJsonObject {
        putJsonArray("coordinate") {
            add(kotlinx.serialization.json.JsonPrimitive(x))
            add(kotlinx.serialization.json.JsonPrimitive(y))
        }
    }

    fun click(x: Int, y: Int) = act("left_click", at(x, y))
    fun doubleClick(x: Int, y: Int) = act("double_click", at(x, y))
    fun rightClick(x: Int, y: Int) = act("right_click", at(x, y))

    fun scroll(x: Int, y: Int, down: Boolean) = act(
        "scroll",
        buildJsonObject {
            putJsonArray("coordinate") {
                add(kotlinx.serialization.json.JsonPrimitive(x))
                add(kotlinx.serialization.json.JsonPrimitive(y))
            }
            put("scroll_direction", if (down) "down" else "up")
            put("scroll_amount", 3)
        },
        delayAfterMs = 150,
    )

    /** Escribe el texto en lo que tenga el foco en el portátil y, si `enter`, pulsa Intro. */
    fun type(text: String, enter: Boolean) {
        if (text.isEmpty() && !enter) return
        scope.launch {
            _ui.update { it.copy(acting = true) }
            try {
                lock.withLock {
                    if (text.isNotEmpty()) repo.screenAction("type", buildJsonObject { put("text", text) })
                    if (enter) repo.screenAction("key", buildJsonObject { put("text", "Return") })
                }
                delay(if (enter) 600 else 200)
                refreshNow.trySend(Unit)
            } catch (e: LemoException) {
                toast(e.message ?: "No se pudo escribir en el portátil.")
            } finally {
                _ui.update { it.copy(acting = false) }
            }
        }
    }

    /** Tecla o combinación con nombres de xdotool: Return, Tab, BackSpace, Escape, ctrl+l… */
    fun key(combo: String) = act("key", buildJsonObject { put("text", combo) }, delayAfterMs = 300)

    private companion object {
        const val FRAME_PAUSE_MS = 400L
        const val RETRY_PAUSE_MS = 3_000L
    }
}
