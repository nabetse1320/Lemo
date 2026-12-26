package app.lemo.android.phone

import android.content.Context
import android.os.Build
import android.os.SystemClock
import app.lemo.android.data.LemoRepository
import app.lemo.android.data.LiveEvent
import app.lemo.android.net.LemoException
import app.lemo.android.protocol.AgentEvent
import app.lemo.android.protocol.PhoneRequest
import app.lemo.android.protocol.formatUiTree
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.dropWhile
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * Ejecuta en el teléfono las acciones que pide el cerebro del portátil (evento phone_request) y le
 * manda el resultado. También le dice al cerebro qué ha encendido el usuario (latido cada 30 s
 * mientras Lemo flotante está activo). Las capturas y el texto nunca se guardan ni se registran.
 */
class PhoneAgent(context: Context, private val repo: LemoRepository, private val scope: CoroutineScope) {
    private val app = context.applicationContext
    private val mutex = Mutex()
    private val jobs = HashMap<String, Job>()
    private val handled = ArrayDeque<String>()
    private var heartbeat: Job? = null

    /** Vuelve a dormir el servicio de accesibilidad cuando Lemo deja de usar el teléfono. */
    private var rest: Job? = null

    fun start() {
        scope.launch { repo.events.collect { onEvent(it) } }
        // Cualquier cambio de lo encendido se avisa enseguida; con Lemo flotante, además, cada 30 s.
        scope.launch {
            PhoneMode.state
                .map { Triple(it.overlay, it.see, it.control) }
                .distinctUntilChanged()
                // Al arrancar sin Lemo flotante no hay nada que contar: si estaba encendido cuando Android
                // cerró la app, el portátil lo da por apagado al faltar los latidos.
                .dropWhile { (overlay, _, _) -> !overlay }
                .collect { (overlay, _, _) ->
                    heartbeat?.cancel()
                    heartbeat = if (overlay) {
                        scope.launch {
                            while (true) {
                                report()
                                delay(STATUS_INTERVAL_MS)
                            }
                        }
                    } else {
                        scope.launch { report() }
                    }
                }
        }
    }

    private suspend fun report() {
        if (repo.config.value == null) return
        val s = PhoneMode.state.value
        val scale = currentScale(app)
        try {
            repo.phoneStatus(s.overlay && s.see, s.overlay && s.control, scale.shotWidth, scale.shotHeight, deviceName())
        } catch (e: LemoException) {
            // Sin conexión o host antiguo: se reintenta en el siguiente latido.
        }
    }

    private fun deviceName(): String =
        listOf(Build.MANUFACTURER, Build.MODEL).filter { it.isNotBlank() }.joinToString(" ").take(60)

    private fun onEvent(live: LiveEvent) {
        when (val e = live.event) {
            is AgentEvent.PhoneRequestEvent -> {
                if (e.id.isEmpty() || e.id in handled) return
                handled.addLast(e.id)
                while (handled.size > 64) handled.removeFirst()
                // Una petición vieja (al reconectar se repiten eventos) no se ejecuta.
                if (e.deadline in 1 until repo.hostNow()) return
                val job = scope.launch { run(live.sessionId, e.id, e.request) }
                synchronized(jobs) { jobs[e.id] = job }
                job.invokeOnCompletion { synchronized(jobs) { jobs.remove(e.id) } }
            }
            is AgentEvent.PhoneCancel -> synchronized(jobs) { jobs.remove(e.id) }?.cancel()
            // Detenida o terminada: la burbuja deja de mostrar «usando el teléfono».
            is AgentEvent.State -> if (e.state == "idle" && PhoneMode.state.value.workingSession == live.sessionId) {
                PhoneMode.setWorking(null)
                restHands()
            }
            else -> Unit
        }
    }

    /** Detiene la acción en curso de esa conversación (botón «Detener» de la burbuja o del aviso). */
    fun stopLocal() {
        val all = synchronized(jobs) { jobs.values.toList().also { jobs.clear() } }
        all.forEach { it.cancel() }
        PhoneMode.setWorking(null)
        restHands()
    }

    /** Despierta el servicio de accesibilidad para usarlo. null si Android no lo tiene activo. */
    private suspend fun wakeHands(): LemoAccessibilityService? {
        val hands = LemoAccessibilityService.instance ?: return null
        // Por si el «terminado» del portátil no llega nunca (sin conexión): se duerme solo al rato.
        restHands(HANDS_IDLE_MS)
        hands.wake()
        return hands
    }

    private fun restHands(afterMs: Long = 0) = synchronized(this) {
        rest?.cancel()
        rest = scope.launch {
            delay(afterMs)
            LemoAccessibilityService.instance?.sleep()
        }
    }

    private suspend fun run(sessionId: String, id: String, request: PhoneRequest?) {
        val result = mutex.withLock {
            val s = PhoneMode.state.value
            when {
                request == null -> Result(false, "La app del teléfono no entiende esa acción. ¿Está Lemo actualizado?")
                !s.overlay -> Result(false, "Lemo flotante está apagado en el teléfono: el usuario tiene que encenderlo.")
                request.action == "screenshot" && !s.see -> Result(false, "«Ver la pantalla» está apagado en el teléfono.")
                request.needsControl && !s.control -> Result(
                    false,
                    "«Controlar el teléfono» está apagado: el usuario tiene que encenderlo en Lemo flotante.",
                )
                else -> {
                    PhoneMode.setWorking(sessionId, label(request))
                    // Lemo deja la pantalla libre: la burbuja no tapa ni roba el foco a la app que usa.
                    if (request.action != "wait") withContext(Dispatchers.Main) { PhoneMode.overlay?.minimize() }
                    try {
                        execute(id, request)
                    } catch (e: kotlinx.coroutines.CancellationException) {
                        throw e
                    } catch (e: RuntimeException) {
                        Result(false, "Falló en el teléfono (${e.javaClass.simpleName}).")
                    }
                }
            }
        }
        try {
            repo.phoneResult(id, result.ok, result.text, result.shot?.base64, result.shot?.width ?: 0, result.shot?.height ?: 0)
        } catch (e: LemoException) {
            // 404: el cerebro ya no espera (detenido o caducado).
        }
    }

    private class Result(val ok: Boolean, val text: String, val shot: PhoneShot? = null)

    private suspend fun execute(id: String, r: PhoneRequest): Result {
        val scale = currentScale(app)
        val hands = if (r.needsControl) wakeHands() else null
        return when (r.action) {
            "screenshot" -> {
                val shot = shot() ?: return Result(false, "No pude hacer la captura. Vuelve a encender «Ver la pantalla».")
                Result(true, "Captura del teléfono (${shot.width}×${shot.height}).", shot)
            }
            "ui_tree" -> {
                val (appName, nodes) = hands?.uiNodes() ?: return Result(false, NO_HANDS)
                Result(true, formatUiTree(appName, nodes, scale))
            }
            "tap", "long_press", "swipe" -> {
                hands ?: return Result(false, NO_HANDS)
                val (x, y) = scale.toScreen(r.x ?: 0, r.y ?: 0)
                val (ok, text) = if (r.action == "swipe") {
                    val (x2, y2) = scale.toScreen(r.x2 ?: 0, r.y2 ?: 0)
                    hands.swipe(x, y, x2, y2)
                } else {
                    hands.press(x.toInt(), y.toInt(), long = r.action == "long_press")
                }
                if (!ok) Result(false, text) else after(text)
            }
            "type" -> {
                hands ?: return Result(false, NO_HANDS)
                if (r.secret.isNotEmpty()) {
                    // Dato de un formulario seguro: se recoge aparte (no viene en el evento) y nunca se guarda.
                    val secret = try {
                        repo.phoneSecret(id)
                    } catch (e: LemoException) {
                        return Result(false, "No pude recoger el dato del formulario seguro. Vuelve a intentarlo.")
                    }
                    val (ok, text) = withContext(Dispatchers.Main) {
                        hands.typeText(secret.text, r.submit, password = secret.password || r.secret == "password")
                    }
                    return if (!ok) Result(false, text) else after(text)
                }
                val (ok, text) = withContext(Dispatchers.Main) { hands.typeText(r.text, r.submit) }
                if (!ok) Result(false, text) else after(text)
            }
            "key" -> {
                hands ?: return Result(false, NO_HANDS)
                if (!hands.pressKey(r.key)) return Result(false, "Android no dejó pulsar «${r.key}».")
                after("Pulsé «${r.key}».")
            }
            "open_app" -> {
                hands ?: return Result(false, NO_HANDS)
                val (ok, text) = withContext(Dispatchers.Default) { hands.openApp(r.app) }
                if (!ok) Result(false, text) else after(text, settleMs = 1500)
            }
            "wait" -> {
                delay((r.seconds * 1000).toLong())
                after("Esperé ${r.seconds} s.", settleMs = 0)
            }
            else -> Result(false, "Acción desconocida.")
        }
    }

    /** Tras una acción: espera a que la pantalla se asiente y adjunta una captura si se puede. */
    private suspend fun after(text: String, settleMs: Long = 700): Result {
        if (settleMs > 0) delay(settleMs)
        val shot = if (PhoneMode.state.value.see) shot() else null
        return Result(true, if (shot != null) "$text Captura adjunta." else text, shot)
    }

    /** Captura sin la ventana flotante delante. */
    private suspend fun shot(): PhoneShot? {
        val capture = PhoneMode.capture ?: return null
        // Quitar la ventana ya produce una imagen nueva: basta con que haya una desde aquí. Pedirla más
        // tarde dejaba la burbuja (y su «Detener») escondida casi un segundo con la pantalla quieta.
        val since = SystemClock.uptimeMillis()
        return try {
            hideOverlay(true)
            capture.capture(after = since)
        } finally {
            hideOverlay(false)
        }
    }

    /**
     * Oculta o muestra la ventana flotante y espera a que el sistema lo dibuje. setHidden va sin
     * withContext: si se pulsa «Detener» a mitad, este se saltaría y la burbuja quedaría invisible.
     * Por lo mismo, ocultarla va dentro del try que la vuelve a mostrar.
     */
    private suspend fun hideOverlay(hidden: Boolean) {
        val overlay = PhoneMode.overlay ?: return
        overlay.setHidden(hidden)
        if (hidden) delay(HIDE_MS)
    }

    private fun label(r: PhoneRequest): String = when (r.action) {
        "screenshot" -> "Mirando la pantalla"
        "ui_tree" -> "Leyendo la pantalla"
        "tap" -> "Tocando"
        "long_press" -> "Manteniendo pulsado"
        "swipe" -> "Deslizando"
        "type" -> "Escribiendo"
        "key" -> "Pulsando un botón"
        "open_app" -> "Abriendo una app"
        else -> "Esperando"
    }

    private companion object {
        const val STATUS_INTERVAL_MS = 30_000L
        const val HANDS_IDLE_MS = 60_000L
        const val HIDE_MS = 120L
        const val NO_HANDS = "El servicio de accesibilidad de Lemo no está activo en el teléfono."
    }
}
