package app.lemo.android

import android.app.Application
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.ProcessLifecycleOwner
import app.lemo.android.data.LemoRepository
import app.lemo.android.notify.LemoChannels
import app.lemo.android.notify.LemoNotifier
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class LemoApp : Application() {
    /** Ámbito del proceso: lo usan el repositorio, los avisos y las acciones de notificación. */
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    /** Repositorio único: conexión, configuración y flujo de eventos. */
    val repository: LemoRepository by lazy { LemoRepository(this, appScope) }

    /** Convierte los eventos del host en avisos cuando la app no está en primer plano. */
    private val notifier: LemoNotifier by lazy { LemoNotifier(this, repository) }

    override fun onCreate() {
        super.onCreate()
        LemoChannels.ensure(this)
        // Los avisos se procesan aquí, no en la interfaz: también con la app cerrada (servicio).
        appScope.launch { repository.events.collect { notifier.onEvent(it) } }
        // El flujo SSE vive con la app en primer plano o con el servicio de avisos; al volver, reconecta con after=.
        ProcessLifecycleOwner.get().lifecycle.addObserver(LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> {
                    repository.setForeground(true)
                    // La app muestra los permisos pendientes: sus avisos de notificación ya no hacen falta.
                    LemoNotifier.cancelAllApprovals(this)
                }
                Lifecycle.Event.ON_STOP -> repository.setForeground(false)
                else -> Unit
            }
        })
    }
}
