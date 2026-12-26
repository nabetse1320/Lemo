package app.lemo.android

import android.app.Application
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import app.lemo.android.data.LemoRepository
import app.lemo.android.data.LinkState
import app.lemo.android.files.AttachmentFiles
import app.lemo.android.notify.LemoChannels
import app.lemo.android.notify.LemoNotifier
import app.lemo.android.overlay.BubbleSize
import app.lemo.android.overlay.OverlayWindow
import app.lemo.android.phone.PhoneAgent
import app.lemo.android.phone.PhoneMode
import app.lemo.android.push.AlertsRoute
import app.lemo.android.ui.AppViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

class LemoApp : Application() {
    /** Ámbito del proceso: lo usan el repositorio, los avisos y las acciones de notificación. */
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    /** Repositorio único: conexión, configuración y flujo de eventos. */
    val repository: LemoRepository by lazy { LemoRepository(this, appScope) }

    /**
     * Estado de la interfaz compartido por la app y Lemo flotante (overlay/FloatingService): los dos
     * muestran la misma conversación. Vive con el proceso; se crea en el hilo principal.
     */
    private val viewModels = ViewModelStore()
    val appViewModel: AppViewModel by lazy {
        ViewModelProvider(viewModels, ViewModelProvider.AndroidViewModelFactory.getInstance(this))[AppViewModel::class.java]
    }

    /** Ejecuta en el teléfono lo que pide el cerebro (solo con lo que el usuario encendió). */
    val phoneAgent: PhoneAgent by lazy { PhoneAgent(this, repository, appScope) }

    /** Convierte los eventos del host en avisos cuando la app no está en primer plano. */
    val notifier: LemoNotifier by lazy { LemoNotifier(this, repository, appScope) }

    /** Avisos con la app cerrada: por FCM o con la conexión permanente. */
    val alertsRoute: AlertsRoute by lazy { AlertsRoute(this, repository) }

    /** Ventana de Lemo flotante mientras está puesta (la fija overlay/FloatingService). */
    @Volatile
    var floatingWindow: OverlayWindow? = null

    /** El chat flotante está abierto, a la vista y con esa conversación (la burbuja sola no cuenta). */
    fun isShownFloating(sessionId: String): Boolean = floatingWindow?.isShowing(sessionId) == true

    override fun onCreate() {
        super.onCreate()
        LemoChannels.ensure(this)
        PhoneMode.load(this)
        BubbleSize.load(this)
        phoneAgent.start()
        // Copias de adjuntos de una ejecución anterior.
        val started = System.currentTimeMillis()
        appScope.launch(Dispatchers.IO) { AttachmentFiles.deleteOlderThan(this@LemoApp, started) }
        // Los avisos se procesan aquí, no en la interfaz: también con la app cerrada (servicio).
        appScope.launch { repository.events.collect { notifier.onEvent(it) } }
        appScope.launch { repository.earlyReplies.collect { notifier.onEvent(it) } }
        // Cada vez que la conexión queda en vivo se revisa si alguna respuesta se perdió por el camino.
        appScope.launch { repository.link.collect { if (it == LinkState.Live) notifier.reconcile() } }
        // Con el portátil a mano se comprueba el registro de avisos (pudo actualizarse, o perderlo). También al
        // emparejar y al olvidar el portátil.
        appScope.launch { repository.link.collect { if (it == LinkState.Live) alertsRoute.sync() } }
        appScope.launch {
            repository.config.map { it?.deviceId }.distinctUntilChanged().drop(1).collect { alertsRoute.sync() }
        }
        // El flujo SSE vive con la app en primer plano o con el servicio de avisos; al volver, reconecta con after=.
        ProcessLifecycleOwner.get().lifecycle.addObserver(LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> {
                    repository.setForeground(true)
                    PhoneMode.turnOffIfUnwanted(this)
                    // La app muestra los permisos pendientes: sus avisos de notificación ya no hacen falta.
                    LemoNotifier.cancelAllApprovals(this)
                }
                Lifecycle.Event.ON_STOP -> {
                    repository.setForeground(false)
                    // Android puede matar la app en segundo plano: el borrador se guarda ya.
                    repository.drafts.flush()
                }
                else -> Unit
            }
        })
    }
}
