package app.lemo.android.push

import android.content.Context
import app.lemo.android.data.LemoRepository
import app.lemo.android.service.BackgroundAlerts
import com.google.android.gms.tasks.Task
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume

/**
 * Por dónde llegan los avisos con la app cerrada: por FCM y, si no se puede (móvil sin servicios de
 * Google, Lemo Host antiguo o sin clave de Firebase), con la conexión permanente de LemoConnectionService.
 */
class AlertsRoute(private val context: Context, private val repo: LemoRepository) {
    private val mutex = Mutex()

    /** Deja todo como pide el ajuste «Avisos con la app cerrada». Se puede repetir. */
    suspend fun sync() = mutex.withLock {
        if (repo.config.value == null || BackgroundAlerts.preference(context) != true) {
            BackgroundAlerts.stop(context)
            repo.unregisterPush()
            forgetToken()
            return@withLock
        }
        token()?.let { repo.registerPush(it) }
        if (repo.config.value?.pushReady == true) BackgroundAlerts.stop(context) else BackgroundAlerts.start(context)
    }

    /** null: compilada sin google-services.json, móvil sin servicios de Google o sin conexión con ellos. */
    private suspend fun token(): String? {
        val messaging = messaging() ?: return null
        messaging.isAutoInitEnabled = true
        return withTimeoutOrNull(TOKEN_TIMEOUT_MS) { messaging.token.result() }
    }

    /** Aunque el portátil no se entere de que se apagaron, con el token borrado ya no puede avisar. */
    private suspend fun forgetToken() {
        val messaging = messaging()?.takeIf { it.isAutoInitEnabled } ?: return
        messaging.isAutoInitEnabled = false
        withTimeoutOrNull(TOKEN_TIMEOUT_MS) { messaging.deleteToken().result() }
    }

    private fun messaging(): FirebaseMessaging? =
        if (FirebaseApp.getApps(context).isEmpty()) null else FirebaseMessaging.getInstance()

    private suspend fun <T> Task<T>.result(): T? = suspendCancellableCoroutine { waiting ->
        addOnCompleteListener { waiting.resume(if (it.isSuccessful) it.result else null) }
    }

    private companion object {
        const val TOKEN_TIMEOUT_MS = 10_000L
    }
}
