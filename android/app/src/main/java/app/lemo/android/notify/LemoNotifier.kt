package app.lemo.android.notify

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import app.lemo.android.MainActivity
import app.lemo.android.R
import app.lemo.android.data.LemoRepository
import app.lemo.android.data.LiveEvent
import app.lemo.android.protocol.AgentEvent

/** Canales de notificación de Lemo. Se crean al arrancar la app (es idempotente). */
object LemoChannels {
    /** Aviso fijo de la conexión en segundo plano: silencioso y de baja importancia. */
    const val CONNECTION = "conexion"

    /** Avisos del host y permisos que pide Lemo: importancia alta. */
    const val ALERTS = "avisos"

    fun ensure(context: Context) {
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(CONNECTION, "Conexión", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Aviso fijo mientras Lemo recibe los avisos con la app cerrada."
                setShowBadge(false)
            },
        )
        nm.createNotificationChannel(
            NotificationChannel(ALERTS, "Avisos", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Avisos de tus tareas y permisos que pide Lemo."
            },
        )
    }
}

/**
 * Convierte eventos del host en notificaciones del sistema, con la app en segundo plano.
 * Con la app en primer plano no se publica nada: el chat ya muestra esos mensajes.
 * Cada aviso se muestra una sola vez (ids guardados en `lemo_notifications`).
 */
class LemoNotifier(context: Context, private val repo: LemoRepository) {
    private val app = context.applicationContext
    private val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val lock = Any()

    /** Procesa un evento del flujo del host (solo lo que puede convertirse en aviso). */
    fun onEvent(live: LiveEvent) {
        when (val event = live.event) {
            is AgentEvent.Notification ->
                if (!repo.isForeground && isRecent(live.at, repo.hostNow())) {
                    showNotice(live.sessionId, event)
                }
            is AgentEvent.ApprovalRequest ->
                if (!repo.isForeground) showApproval(live.sessionId, event.id, event.summary, event.kind == "handoff", event.choices.isNotEmpty())
            // Resuelto en cualquier sitio (también en la app): el aviso ya no hace falta.
            is AgentEvent.ApprovalResolved -> cancelApproval(app, event.id)
            // Formulario seguro: el aviso solo dice qué pide; los campos se rellenan en la app.
            is AgentEvent.SecureFormRequest ->
                if (!repo.isForeground) {
                    showApproval(live.sessionId, event.form.id, "Lemo te pide datos: ${event.form.title}. Toca para rellenarlos en Lemo.", question = true)
                }
            is AgentEvent.SecureFormResolved -> cancelApproval(app, event.id)
            else -> Unit
        }
    }

    private fun showNotice(sessionId: String, event: AgentEvent.Notification) {
        if (!canPost() || !markSeen(TAG_NOTICE + event.id)) return
        val notification = NotificationCompat.Builder(app, LemoChannels.ALERTS)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(event.title.ifBlank { "Lemo" })
            .setContentText(event.text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(event.text))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(if (event.taskId.isNotEmpty()) openTaskIntent(event.taskId) else openAppIntent(sessionId))
            .build()
        post(TAG_NOTICE + event.id, NOTICE_ID, notification)
    }

    private fun showApproval(sessionId: String, id: String, summary: String, handoff: Boolean = false, question: Boolean = false) {
        if (!canPost() || !markSeen(TAG_APPROVAL + id)) return
        val text = summary.ifBlank { "Toca para responder en Lemo." }
        // Petición de ayuda (iniciar sesión, captcha…): otro título y «Ya terminé» / «Cancelar».
        val title = if (question) "Lemo tiene una pregunta" else if (handoff) TITLE_HANDOFF else TITLE_APPROVAL
        // En la pantalla de bloqueo solo se ve el título genérico, no el texto del permiso.
        val genericVersion = NotificationCompat.Builder(app, LemoChannels.ALERTS)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .build()
        val notification = NotificationCompat.Builder(app, LemoChannels.ALERTS)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(false)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(genericVersion)
            // Petición de ayuda: al tocarla se abre la pantalla del portátil para hacerlo desde el móvil.
            .setContentIntent(if (handoff) openRemoteIntent(sessionId) else openAppIntent(sessionId))
            .apply { if (handoff) addAction(0, "Abrir pantalla", openRemoteIntent(sessionId)) }
            .apply {
                if (question) addAction(0, "Elegir", openAppIntent(sessionId))
                else {
                    addAction(0, if (handoff) "Ya terminé" else "Permitir", answerIntent(id, allow = true))
                    addAction(0, if (handoff) "Cancelar" else "No", answerIntent(id, allow = false))
                }
            }
            .build()
        post(TAG_APPROVAL + id, APPROVAL_NOTIFICATION_ID, notification)
    }

    /** Abre la app; si el aviso es de una conversación, la abre directamente. */
    private fun openAppIntent(sessionId: String): PendingIntent {
        val intent = Intent(app, MainActivity::class.java).apply {
            if (sessionId.isNotEmpty()) putExtra(MainActivity.EXTRA_OPEN_SESSION, sessionId)
        }
        // El código de petición distingue los avisos: PendingIntent no compara los extras.
        return PendingIntent.getActivity(
            app,
            sessionId.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    /** Abre la pantalla del portátil (petición de ayuda), encima de su conversación. */
    private fun openRemoteIntent(sessionId: String): PendingIntent {
        val intent = Intent(app, MainActivity::class.java).apply {
            putExtra(MainActivity.EXTRA_OPEN_REMOTE, sessionId)
        }
        return PendingIntent.getActivity(
            app,
            "remote:$sessionId".hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    /** Abre la app en el detalle de la tarea (aviso de una tarea programada). */
    private fun openTaskIntent(taskId: String): PendingIntent {
        val intent = Intent(app, MainActivity::class.java).apply {
            putExtra(MainActivity.EXTRA_OPEN_TASK, taskId)
        }
        return PendingIntent.getActivity(
            app,
            "task:$taskId".hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    /** Botón «Permitir» / «No»: lo atiende ApprovalActionReceiver. */
    private fun answerIntent(id: String, allow: Boolean): PendingIntent {
        val intent = Intent(app, ApprovalActionReceiver::class.java).apply {
            action = ApprovalActionReceiver.ACTION
            putExtra(ApprovalActionReceiver.EXTRA_ID, id)
            putExtra(ApprovalActionReceiver.EXTRA_ALLOW, allow)
        }
        val code = (id.hashCode() shl 1) or (if (allow) 1 else 0)
        return PendingIntent.getBroadcast(
            app,
            code,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun canPost(): Boolean {
        val permitted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(app, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        return permitted && NotificationManagerCompat.from(app).areNotificationsEnabled()
    }

    @SuppressLint("MissingPermission") // Comprobado en canPost().
    private fun post(tag: String, id: Int, notification: Notification) {
        NotificationManagerCompat.from(app).notify(tag, id, notification)
    }

    /**
     * Anota el id como avisado. Devuelve false si ya se avisó antes (reenvío tras reconectar o
     * tras reiniciar la app), así que no se vuelve a sonar.
     */
    private fun markSeen(key: String): Boolean {
        synchronized(lock) {
            val seen = SeenIds.fromStorage(prefs.getString(KEY_SEEN, null))
            if (!seen.add(key)) return false
            prefs.edit().putString(KEY_SEEN, seen.toStorage()).apply()
            return true
        }
    }

    companion object {
        /** Ids fijos de las notificaciones (junto con la etiqueta, identifican cada aviso). */
        const val NOTICE_ID = 2
        const val APPROVAL_NOTIFICATION_ID = 3

        private const val PREFS = "lemo_notifications"
        private const val KEY_SEEN = "seen"
        private const val TAG_NOTICE = "notice:"
        private const val TAG_APPROVAL = "approval:"
        private const val TITLE_APPROVAL = "Lemo necesita permiso"
        private const val TITLE_HANDOFF = "Lemo necesita tu ayuda"

        /** Quita el aviso de un permiso (respondido, resuelto o ya no pendiente). */
        fun cancelApproval(context: Context, id: String) {
            NotificationManagerCompat.from(context).cancel(TAG_APPROVAL + id, APPROVAL_NOTIFICATION_ID)
        }

        /** Al volver a la app se quitan los avisos de permisos: el chat ya los muestra. */
        fun cancelAllApprovals(context: Context) {
            val nm = context.getSystemService(NotificationManager::class.java)
            nm.activeNotifications
                .filter { it.id == APPROVAL_NOTIFICATION_ID && it.tag?.startsWith(TAG_APPROVAL) == true }
                .forEach { nm.cancel(it.tag, it.id) }
        }
    }
}
