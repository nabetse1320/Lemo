package app.lemo.android.service

import android.annotation.SuppressLint
import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import app.lemo.android.MainActivity
import app.lemo.android.R
import app.lemo.android.data.HostConfig
import app.lemo.android.data.LemoRepository
import app.lemo.android.data.LinkState
import app.lemo.android.data.appRepository
import app.lemo.android.notify.LemoChannels
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

/**
 * Mantiene la conexión de eventos con el portátil con la app cerrada, para recibir avisos.
 * Mientras vive, el repositorio mantiene el flujo SSE (ver LemoRepository.setServiceActive).
 * Solo hace falta si los avisos no pueden llegar por FCM (ver push/AlertsRoute.kt). Se detiene cuando
 * pasan a llegar por FCM, si el usuario los desactiva o si se desempareja el móvil.
 */
class LemoConnectionService : Service() {
    /** En el hilo principal, como onDestroy: así ninguna actualización vuelve a poner el aviso fijo después de quitarlo. */
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var repo: LemoRepository

    override fun onCreate() {
        super.onCreate()
        repo = appRepository(this)
        LemoChannels.ensure(this)
        repo.setServiceActive(true)
        scope.launch {
            combine(repo.config, repo.link) { config, link -> config to link }
                .collect { (config, link) ->
                    if (config == null) {
                        stopSelf()
                    } else {
                        updateNotification(config, link)
                    }
                }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Hay que llamar a startForeground enseguida, incluso si luego se para por falta de portátil.
        val config = repo.config.value
        ServiceCompat.startForeground(
            this,
            NOTIFICATION_ID,
            buildNotification(textFor(config?.hostName, repo.link.value)),
            foregroundServiceType(),
        )
        if (config == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        // Si el sistema la mata, la vuelve a arrancar.
        return START_STICKY
    }

    override fun onDestroy() {
        scope.cancel()
        repo.setServiceActive(false)
        // Al parar justo tras actualizarlo, Android puede dejar el aviso fijo en la barra.
        NotificationManagerCompat.from(this).cancel(NOTIFICATION_ID)
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun updateNotification(config: HostConfig, link: LinkState) {
        notify(buildNotification(textFor(config.hostName, link)))
    }

    /** Texto del aviso fijo, según el estado del enlace. */
    private fun textFor(hostName: String?, link: LinkState): String {
        if (hostName == null) return "Sin portátil emparejado"
        val host = hostName.ifBlank { "tu portátil" }
        return when (link) {
            LinkState.Live -> "Conectado a $host · recibirás los avisos"
            is LinkState.Retrying -> "Reconectando…"
            LinkState.NoNetwork -> "Sin conexión a internet · esperando a que vuelva"
            else -> "Conectando…"
        }
    }

    private fun buildNotification(text: String) =
        NotificationCompat.Builder(this, LemoChannels.CONNECTION)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Lemo")
            .setContentText(text)
            .setContentIntent(
                PendingIntent.getActivity(
                    this,
                    0,
                    Intent(this, MainActivity::class.java),
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                ),
            )
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()

    @SuppressLint("MissingPermission") // Sin permiso de notificaciones el aviso fijo no se ve, pero el servicio sigue.
    private fun notify(notification: Notification) {
        NotificationManagerCompat.from(this).notify(NOTIFICATION_ID, notification)
    }

    /** Tipo «specialUse» desde Android 14 (el resto de versiones no lo usan). */
    private fun foregroundServiceType(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        } else {
            0
        }

    companion object {
        const val NOTIFICATION_ID = 1
    }
}
