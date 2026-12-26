package app.lemo.android.push

import app.lemo.android.LemoApp
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull

/** Avisos que llegan por FCM, también con la app cerrada. Android da unos segundos para mostrarlos. */
class LemoMessagingService : FirebaseMessagingService() {
    private val app get() = application as LemoApp

    override fun onMessageReceived(message: RemoteMessage) {
        val config = app.repository.config.value ?: return
        val content = openPush(message.data["e"].orEmpty(), config.pushKey, config.deviceId) ?: return
        app.notifier.onPush(content)
    }

    /** Google cambió el token de este móvil: el portátil tiene que conocer el nuevo. */
    override fun onNewToken(token: String) {
        runBlocking { withTimeoutOrNull(SYNC_TIMEOUT_MS) { app.alertsRoute.sync() } }
    }

    private companion object {
        const val SYNC_TIMEOUT_MS = 15_000L
    }
}
