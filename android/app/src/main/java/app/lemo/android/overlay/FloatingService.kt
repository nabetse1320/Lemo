package app.lemo.android.overlay

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.IBinder
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import app.lemo.android.LemoApp
import app.lemo.android.MainActivity
import app.lemo.android.R
import app.lemo.android.data.appRepository
import app.lemo.android.notify.LemoChannels
import app.lemo.android.phone.PhoneMode
import app.lemo.android.phone.ScreenCapture
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/**
 * Lemo flotante: servicio en primer plano que muestra la burbuja y el chat compacto sobre las demás
 * apps y, si el usuario lo concede, guarda el permiso de captura de pantalla (MediaProjection). El
 * aviso fijo dice en todo momento qué está encendido y tiene «Detener» y «Cerrar».
 */
class FloatingService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var window: OverlayWindow? = null
    private var projectionType = false
    /** Llamada de voz en curso: el servicio lleva también el tipo microphone (escuchar con la app detrás). */
    private var micType = false

    override fun onCreate() {
        super.onCreate()
        LemoChannels.ensure(this)
        appRepository(this).setOverlayActive(true)
        scope.launch {
            PhoneMode.state
                .map { Triple(it.see, it.control, it.workingSession != null) }
                .distinctUntilChanged()
                .collect { notifyState() }
        }
        scope.launch {
            (application as LemoApp).appViewModel.call
                .map { it.active }
                .distinctUntilChanged()
                .collect { active ->
                    if (micType == active) return@collect
                    micType = active
                    startInForeground(withProjection = projectionType)
                }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Siempre primero el aviso fijo (obligatorio enseguida al arrancar en primer plano).
        startInForeground(withProjection = projectionType)
        when (intent?.action) {
            ACTION_CLOSE -> {
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_STOP_WORK -> stopWork()
            ACTION_STOP_SEE -> stopCapture()
            ACTION_PROJECTION -> startCapture(intent)
        }
        if (!Settings.canDrawOverlays(this)) {
            stopSelf()
            return START_NOT_STICKY
        }
        showWindow()
        return START_NOT_STICKY
    }

    private fun showWindow() {
        if (window != null) return
        val app = application as LemoApp
        val w = OverlayWindow(this, app.appViewModel, object : FloatingActions {
            override fun close() {
                stopSelf()
            }

            override fun openApp() {
                window?.collapse()
                startActivity(Intent(this@FloatingService, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }

            override fun stopWork() = this@FloatingService.stopWork()

            override fun setSee(on: Boolean) {
                if (!on) return stopCapture()
                // Android no acepta la respuesta a su aviso si hay una ventana flotante tapándolo.
                window?.stepAside()
                startActivity(CaptureRequestActivity.intent(this@FloatingService))
            }

            override fun openAccessibility() {
                window?.minimize()
                try {
                    startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                } catch (e: ActivityNotFoundException) {
                    // Sin pantalla de accesibilidad: el aviso de la burbuja ya dice dónde activarlo.
                }
            }
        })
        w.show()
        window = w
        app.floatingWindow = w
        PhoneMode.overlay = w
        PhoneMode.setOverlay(true)
    }

    /** Botón «Detener»: para a Lemo en la conversación y lo que esté haciendo en el teléfono. */
    private fun stopWork() {
        val app = application as LemoApp
        val session = PhoneMode.state.value.workingSession
        app.phoneAgent.stopLocal()
        val vm = app.appViewModel
        if (session != null && session != vm.chat.value.sessionId) {
            app.appScope.launch {
                try {
                    appRepository(this@FloatingService).stop(session)
                } catch (e: Exception) {
                    // Sin conexión: el cerebro cancela solo al caducar la acción.
                }
            }
        } else {
            vm.stopGeneration()
        }
    }

    private fun startCapture(intent: Intent) {
        val code = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
        @Suppress("DEPRECATION")
        val data: Intent = (if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java) else intent.getParcelableExtra(EXTRA_RESULT_DATA))
            ?: return
        if (code != Activity.RESULT_OK) return
        stopCapture()
        // Android 14+: el servicio tiene que estar en primer plano con tipo mediaProjection antes de usar el permiso.
        projectionType = true
        startInForeground(withProjection = true)
        val mpm = getSystemService(MediaProjectionManager::class.java)
        val projection = try {
            mpm.getMediaProjection(code, data)
        } catch (e: RuntimeException) {
            null
        } ?: run {
            projectionType = false
            return
        }
        PhoneMode.capture = try {
            ScreenCapture(this, projection) {
                PhoneMode.capture = null
                PhoneMode.setSee(false)
            }
        } catch (e: RuntimeException) {
            projection.stop()
            projectionType = false
            return
        }
        PhoneMode.setSee(true)
    }

    private fun stopCapture() {
        PhoneMode.capture?.release()
        PhoneMode.capture = null
        PhoneMode.setSee(false)
        if (projectionType) {
            projectionType = false
            startInForeground(withProjection = false)
        }
    }

    override fun onDestroy() {
        scope.cancel()
        (application as LemoApp).phoneAgent.stopLocal()
        stopCapture()
        (application as LemoApp).floatingWindow = null
        window?.remove()
        window = null
        PhoneMode.overlay = null
        PhoneMode.setOverlay(false)
        appRepository(this).setOverlayActive(false)
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun startInForeground(withProjection: Boolean) {
        val mic = micType && ContextCompat.checkSelfPermission(this, android.Manifest.permission.RECORD_AUDIO) ==
            android.content.pm.PackageManager.PERMISSION_GRANTED
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, buildNotification(), serviceType(withProjection, mic))
        } catch (e: RuntimeException) {
            // Android no deja añadir el micrófono ahora (p. ej. la llamada empezó con Lemo en segundo plano): sin él.
            if (!mic) throw e
            ServiceCompat.startForeground(this, NOTIFICATION_ID, buildNotification(), serviceType(withProjection, false))
        }
    }

    private fun serviceType(withProjection: Boolean, mic: Boolean): Int {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return 0
        var type = if (withProjection) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION else 0
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && mic) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        return type
    }

    @SuppressLint("MissingPermission")
    private fun notifyState() {
        NotificationManagerCompat.from(this).notify(NOTIFICATION_ID, buildNotification())
    }

    private fun buildNotification(): Notification {
        val s = PhoneMode.state.value
        val parts = buildList {
            add("Lemo flotante")
            if (micType) add("en llamada")
            if (s.see) add("viendo la pantalla")
            if (s.control) add("puede controlar el teléfono")
        }
        val text = if (s.workingSession != null) "Lemo está usando tu teléfono. Toca «Detener» para pararlo." else parts.joinToString(" · ")
        val builder = NotificationCompat.Builder(this, LemoChannels.CONNECTION)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Lemo flotante")
            .setContentText(text)
            .setContentIntent(activityIntent())
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
        if (s.workingSession != null) builder.addAction(0, "Detener", serviceIntent(ACTION_STOP_WORK, 1))
        if (s.see) builder.addAction(0, "Dejar de ver", serviceIntent(ACTION_STOP_SEE, 2))
        builder.addAction(0, "Cerrar", serviceIntent(ACTION_CLOSE, 3))
        return builder.build()
    }

    private fun activityIntent() = PendingIntent.getActivity(
        this,
        0,
        Intent(this, MainActivity::class.java),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private fun serviceIntent(action: String, code: Int) = PendingIntent.getService(
        this,
        code,
        Intent(this, FloatingService::class.java).setAction(action),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    companion object {
        const val NOTIFICATION_ID = 7
        private const val ACTION_CLOSE = "app.lemo.android.floating.CLOSE"
        private const val ACTION_STOP_WORK = "app.lemo.android.floating.STOP_WORK"
        private const val ACTION_STOP_SEE = "app.lemo.android.floating.STOP_SEE"
        private const val ACTION_PROJECTION = "app.lemo.android.floating.PROJECTION"
        private const val EXTRA_RESULT_CODE = "code"
        private const val EXTRA_RESULT_DATA = "data"

        /** Enciende Lemo flotante. Hace falta el permiso «Mostrar sobre otras apps». */
        fun start(context: Context) {
            ContextCompat.startForegroundService(context, Intent(context, FloatingService::class.java))
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, FloatingService::class.java))
        }

        /** Entrega el permiso de captura que dio el usuario (resultado de createScreenCaptureIntent). */
        fun startCapture(context: Context, resultCode: Int, data: Intent) {
            ContextCompat.startForegroundService(
                context,
                Intent(context, FloatingService::class.java)
                    .setAction(ACTION_PROJECTION)
                    .putExtra(EXTRA_RESULT_CODE, resultCode)
                    .putExtra(EXTRA_RESULT_DATA, data),
            )
        }

        fun stopCapture(context: Context) {
            if (!PhoneMode.state.value.overlay) return
            context.startService(Intent(context, FloatingService::class.java).setAction(ACTION_STOP_SEE))
        }
    }
}
