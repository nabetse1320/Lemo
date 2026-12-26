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
import app.lemo.android.LemoApp
import app.lemo.android.MainActivity
import app.lemo.android.R
import app.lemo.android.data.LemoRepository
import app.lemo.android.data.LiveEvent
import app.lemo.android.net.LemoException
import app.lemo.android.protocol.AgentEvent
import app.lemo.android.push.PushContent
import app.lemo.android.service.BackgroundAlerts
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull

/** Canales de notificación de Lemo. Se crean al arrancar la app (es idempotente). */
object LemoChannels {
    /** Aviso fijo de la conexión en segundo plano: silencioso y de baja importancia. */
    const val CONNECTION = "conexion"

    /** Avisos del host y permisos que pide Lemo: importancia alta. */
    const val ALERTS = "avisos"

    /** Respuestas a lo que se pidió desde este móvil: canal propio para poder silenciarlo aparte. */
    const val REPLIES = "respuestas"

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
        nm.createNotificationChannel(
            NotificationChannel(REPLIES, "Respuestas", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Cuando Lemo termina algo que le pediste desde este móvil."
            },
        )
    }
}

/**
 * Convierte eventos del host en notificaciones del sistema, con la app en segundo plano.
 * Con la app en primer plano no se publica nada: el chat ya muestra esos mensajes.
 * Cada aviso se muestra una sola vez (ids guardados en `lemo_notifications`; las respuestas, con la
 * lista de peticiones pendientes del repositorio).
 */
class LemoNotifier(context: Context, private val repo: LemoRepository, private val scope: CoroutineScope) {
    private val app = context.applicationContext
    private val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val lock = Any()

    /** Títulos vistos en session_updated, para no pedirlos al portátil al avisar. */
    private val titles = LinkedHashMap<String, String>()
    private val reconcileMutex = Mutex()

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
            // MessagePart es intermedio: solo MessageDone o Error terminan una petición. En un grupo, el último.
            is AgentEvent.MessageDone -> if (!event.more) onReplyEnd(live)
            is AgentEvent.Error -> onReplyEnd(live)
            is AgentEvent.InterjectionRead -> repo.pendingReplies.read(live.sessionId, event.ids)
            is AgentEvent.InterjectionDropped -> repo.pendingReplies.read(live.sessionId, event.ids)
            is AgentEvent.SessionUpdated -> rememberTitle(event.session.id, event.session.title)
            // Hueco en el flujo: algún final pudo perderse.
            AgentEvent.Resync -> scope.launch { reconcile() }
            else -> Unit
        }
    }

    /**
     * Aviso llegado por FCM, con la app cerrada o sin conexión en vivo. Puede ser antiguo (móvil apagado
     * o sin red): el portátil ya le puso caducidad. Lo que ya se avisó por la conexión no se repite.
     */
    fun onPush(content: PushContent) {
        if (BackgroundAlerts.preference(app) != true) return
        val live = content.live
        when (val event = live.event) {
            is AgentEvent.Notification -> if (!repo.isForeground) showNotice(live.sessionId, event)
            // Resuelto antes de que llegue la petición (FCM no asegura el orden): ya no se muestra.
            is AgentEvent.ApprovalResolved -> dismissApproval(event.id)
            is AgentEvent.SecureFormResolved -> dismissApproval(event.id)
            is AgentEvent.MessageDone, is AgentEvent.Error ->
                if (repo.pendingReplies.finishPushed(live) && shouldAnnounce(live.sessionId)) {
                    showReply(live.sessionId, content.title, endText(event), failed = event is AgentEvent.Error)
                }
            else -> onEvent(live)
        }
    }

    private fun dismissApproval(id: String) {
        markSeen(TAG_APPROVAL + id)
        cancelApproval(app, id)
    }

    /**
     * Peticiones pendientes cuyo final no llegó por el flujo (Android mató el proceso, o el host ya
     * no guarda el evento): si el portátil ya no trabaja en ellas, se avisa con lo que dice el
     * historial. Se llama cada vez que la conexión queda en vivo.
     */
    suspend fun reconcile() = reconcileMutex.withLock {
        val pending = repo.pendingReplies.snapshot()
        if (pending.isEmpty()) return@withLock
        val busy = try {
            repo.brainStatus().busy.toSet()
        } catch (e: LemoException) {
            return@withLock
        }
        for ((sessionId, entry) in pending) {
            if (sessionId in busy) continue
            val detail = try {
                repo.getSession(sessionId)
            } catch (e: LemoException) {
                // Borrada en otro sitio: ya no hay nada que esperar.
                if (e.status == 404) repo.pendingReplies.claim(sessionId, entry)
                continue
            }
            if (!repo.pendingReplies.claim(sessionId, entry)) continue
            val outcome = replyOutcome(detail.messages, entry.sentAt)
            if (repo.hostNow() - outcome.at > MAX_REPLY_AGE_MS || !shouldAnnounce(sessionId)) continue
            val text = outcome.text?.let { replyPreview(it).ifEmpty { REPLY_EMPTY } } ?: REPLY_UNKNOWN
            showReply(sessionId, detail.title, text, failed = outcome.text == null)
        }
    }

    /**
     * Llegó un final con mensajes que constan en cola: se pregunta al portátil si sigue con ellos.
     * Con margen, porque tras el final aún tarda un momento en dejar de constar como ocupado.
     */
    private fun recheck(sessionId: String) {
        scope.launch {
            for (wait in RECHECK_DELAYS_MS) {
                delay(wait)
                if (!repo.pendingReplies.waitsForQueue(sessionId)) return@launch
                reconcile()
            }
        }
    }

    private fun endText(event: AgentEvent): String = when (event) {
        is AgentEvent.MessageDone -> replyPreview(event.rest?.takeIf { it.isNotBlank() } ?: event.text).ifEmpty { REPLY_EMPTY }
        is AgentEvent.Error -> "No pudo terminar: " + replyPreview(event.message)
        else -> REPLY_EMPTY
    }

    private fun onReplyEnd(live: LiveEvent) {
        val sessionId = live.sessionId
        // Se quita de pendientes aunque no se avise (app delante): ya se ve en el chat.
        if (sessionId.isEmpty()) return
        if (!repo.pendingReplies.finish(live)) {
            if (repo.pendingReplies.waitsForQueue(sessionId)) recheck(sessionId)
            return
        }
        if (!shouldAnnounce(sessionId)) return
        // El título puede costar una llamada al portátil: no se frena el resto de eventos.
        scope.launch {
            val title = synchronized(lock) { titles[sessionId] }
                ?: withTimeoutOrNull(TITLE_TIMEOUT_MS) {
                    try {
                        repo.getSession(sessionId).title
                    } catch (e: LemoException) {
                        null
                    }
                }
            if (shouldAnnounce(sessionId)) showReply(sessionId, title.orEmpty(), endText(live.event), failed = live.event is AgentEvent.Error)
        }
    }

    /**
     * Las respuestas se avisan solo con «Avisos con la app cerrada» encendido y si no están a la
     * vista: ni la app en primer plano ni esa conversación abierta en Lemo flotante.
     */
    private fun shouldAnnounce(sessionId: String): Boolean =
        BackgroundAlerts.preference(app) == true &&
            !repo.isForeground &&
            (app as? LemoApp)?.isShownFloating(sessionId) != true

    private fun rememberTitle(sessionId: String, title: String) {
        if (title.isBlank()) return
        synchronized(lock) {
            titles.remove(sessionId)
            titles[sessionId] = title
            while (titles.size > MAX_TITLES) titles.remove(titles.keys.first())
        }
    }

    private fun showReply(sessionId: String, title: String, text: String, failed: Boolean) {
        if (!canPost()) return
        // En la pantalla de bloqueo no se ve ni el título de la conversación ni la respuesta.
        val genericVersion = NotificationCompat.Builder(app, LemoChannels.REPLIES)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(if (failed) "Lemo no pudo terminar" else "Lemo te respondió")
            .build()
        val notification = NotificationCompat.Builder(app, LemoChannels.REPLIES)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title.ifBlank { "Lemo" })
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(genericVersion)
            .setContentIntent(openAppIntent(sessionId))
            .build()
        post(TAG_REPLY + sessionId, REPLY_NOTIFICATION_ID, notification)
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
        const val REPLY_NOTIFICATION_ID = 4

        /** Preferencias de los avisos (aquí guarda también el repositorio las peticiones pendientes). */
        const val PREFS = "lemo_notifications"
        private const val KEY_SEEN = "seen"
        private const val TAG_NOTICE = "notice:"
        private const val TAG_APPROVAL = "approval:"
        private const val TITLE_APPROVAL = "Lemo necesita permiso"
        private const val TITLE_HANDOFF = "Lemo necesita tu ayuda"
        private const val TAG_REPLY = "reply:"
        private const val REPLY_EMPTY = "Lemo terminó."
        private const val REPLY_UNKNOWN = "Lemo ya no está trabajando en esto. Ábrela para ver cómo quedó."
        private const val MAX_TITLES = 50
        private const val TITLE_TIMEOUT_MS = 3_000L
        private val RECHECK_DELAYS_MS = longArrayOf(2_000, 8_000, 30_000)

        /** Quita el aviso de respuesta de una conversación (ya se está viendo, o se borró). */
        fun cancelReply(context: Context, sessionId: String) {
            NotificationManagerCompat.from(context).cancel(TAG_REPLY + sessionId, REPLY_NOTIFICATION_ID)
        }

        fun cancelAllReplies(context: Context) {
            val nm = context.getSystemService(NotificationManager::class.java)
            nm.activeNotifications
                .filter { it.id == REPLY_NOTIFICATION_ID && it.tag?.startsWith(TAG_REPLY) == true }
                .forEach { nm.cancel(it.tag, it.id) }
        }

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
