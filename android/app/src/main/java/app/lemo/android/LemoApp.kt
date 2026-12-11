package app.lemo.android

import android.app.Application
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.ProcessLifecycleOwner
import app.lemo.android.data.LemoRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

class LemoApp : Application() {
    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    /** Repositorio único: conexión, configuración y flujo de eventos. */
    val repository: LemoRepository by lazy { LemoRepository(this, appScope) }

    override fun onCreate() {
        super.onCreate()
        // El flujo SSE solo vive con la app en primer plano; al volver, reconecta con after=.
        ProcessLifecycleOwner.get().lifecycle.addObserver(LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> repository.setForeground(true)
                Lifecycle.Event.ON_STOP -> repository.setForeground(false)
                else -> Unit
            }
        })
    }
}
