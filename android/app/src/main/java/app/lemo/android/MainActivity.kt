package app.lemo.android

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.LaunchedEffect
import app.lemo.android.share.ACTION_SHARE_IN
import app.lemo.android.share.SharedContent
import app.lemo.android.share.readShared
import app.lemo.android.ui.AppViewModel
import app.lemo.android.ui.LemoRoot
import app.lemo.android.ui.theme.LemoTheme
import kotlinx.coroutines.channels.Channel

/** Única actividad: toda la interfaz está en Compose (ver ui/LemoRoot.kt). */
class MainActivity : ComponentActivity() {
    /** Enlaces lemo://pair recibidos; la interfaz los consume cuando ya existe el ViewModel. */
    private val pairLinks = Channel<String>(Channel.UNLIMITED)

    /** Conversaciones a abrir desde un aviso (EXTRA_OPEN_SESSION); la interfaz las consume. */
    private val sessionLinks = Channel<String>(Channel.UNLIMITED)

    /** Tareas a abrir desde un aviso de tarea (EXTRA_OPEN_TASK); la interfaz las consume. */
    private val taskLinks = Channel<String>(Channel.UNLIMITED)

    /** Pantalla del portátil a abrir desde una petición de ayuda (EXTRA_OPEN_REMOTE: conversación o ""). */
    private val remoteLinks = Channel<String>(Channel.UNLIMITED)

    /** Lo compartido desde otras apps (ver share/ShareActivity); la interfaz lo consume. */
    private val shares = Channel<SharedContent>(Channel.UNLIMITED)

    override fun onStart() {
        super.onStart()
        (application as LemoApp).appViewModel.onChatShown()
    }

    override fun onResume() {
        super.onResume()
        requestHighRefreshRate()
    }

    /**
     * En «automático» muchos móviles dejan las apps a 60 Hz. Pedimos el modo de mayor frecuencia con
     * la misma resolución que el actual (p. ej. 120 Hz); si la pantalla no tiene más, no cambia nada.
     */
    @Suppress("DEPRECATION")
    private fun requestHighRefreshRate() {
        val display = windowManager.defaultDisplay ?: return
        val current = display.mode
        val best = display.supportedModes
            .filter { it.physicalWidth == current.physicalWidth && it.physicalHeight == current.physicalHeight }
            .maxByOrNull { it.refreshRate } ?: return
        if (best.refreshRate <= current.refreshRate + 1f && window.attributes.preferredDisplayModeId == best.modeId) return
        window.attributes = window.attributes.also {
            it.preferredDisplayModeId = best.modeId
            it.preferredRefreshRate = best.refreshRate
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        requestHighRefreshRate()
        // Solo en la primera creación: al girar la pantalla el mismo intent se procesaría otra vez.
        if (savedInstanceState == null) {
            queueLink(intent)
            queueSession(intent)
            queueTask(intent)
            queueRemote(intent)
            queueShare(intent)
        }
        setContent {
            LemoTheme {
                // Mismo estado que Lemo flotante (ver LemoApp.appViewModel).
                val vm: AppViewModel = (application as LemoApp).appViewModel
                LaunchedEffect(Unit) {
                    for (text in pairLinks) vm.onPairLinkText(text)
                }
                LaunchedEffect(Unit) {
                    for (sessionId in sessionLinks) vm.openFromNotification(sessionId)
                }
                LaunchedEffect(Unit) {
                    for (taskId in taskLinks) vm.openTaskFromNotification(taskId)
                }
                LaunchedEffect(Unit) {
                    for (sessionId in remoteLinks) vm.openRemoteFromNotification(sessionId)
                }
                LaunchedEffect(Unit) {
                    for (content in shares) vm.receiveShared(content)
                }
                LemoRoot(vm)
            }
        }
    }

    /** Con launchMode singleTop, abrir un lemo://pair o un aviso con la app ya abierta llega aquí. */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        queueLink(intent)
        queueSession(intent)
        queueTask(intent)
        queueRemote(intent)
        queueShare(intent)
    }

    /** Desde recientes llega otra vez el mismo intent: no se añade dos veces. */
    private fun queueShare(intent: Intent?) {
        if (intent?.action != ACTION_SHARE_IN) return
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) shares.trySend(readShared(intent, packageName))
        intent.action = Intent.ACTION_MAIN
    }

    private fun queueRemote(intent: Intent?) {
        if (intent?.hasExtra(EXTRA_OPEN_REMOTE) != true) return
        val sessionId = intent.getStringExtra(EXTRA_OPEN_REMOTE).orEmpty()
        intent.removeExtra(EXTRA_OPEN_REMOTE)
        remoteLinks.trySend(sessionId)
    }

    /** Un aviso de tarea pide abrir su detalle. Se quita el extra para no volver a abrirlo al reprocesar. */
    private fun queueTask(intent: Intent?) {
        val taskId = intent?.getStringExtra(EXTRA_OPEN_TASK)?.takeIf { it.isNotEmpty() } ?: return
        intent.removeExtra(EXTRA_OPEN_TASK)
        taskLinks.trySend(taskId)
    }

    private fun queueLink(intent: Intent?) {
        val data = intent?.dataString ?: return
        if (data.startsWith("lemo://", ignoreCase = true)) pairLinks.trySend(data)
    }

    /** Un aviso pide abrir una conversación. Se quita el extra para no volver a abrirla al reprocesar el intent. */
    private fun queueSession(intent: Intent?) {
        val sessionId = intent?.getStringExtra(EXTRA_OPEN_SESSION)?.takeIf { it.isNotEmpty() } ?: return
        intent.removeExtra(EXTRA_OPEN_SESSION)
        sessionLinks.trySend(sessionId)
    }

    companion object {
        /** Id de la conversación a abrir (lo pone el aviso de LemoNotifier). */
        const val EXTRA_OPEN_SESSION = "app.lemo.android.OPEN_SESSION"

        /** Id de la tarea cuyo detalle se abre (lo pone el aviso de una tarea en LemoNotifier). */
        const val EXTRA_OPEN_TASK = "app.lemo.android.OPEN_TASK"

        /** Abre la pantalla del portátil; valor: la conversación que pidió ayuda (o ""). */
        const val EXTRA_OPEN_REMOTE = "app.lemo.android.OPEN_REMOTE"
    }
}
