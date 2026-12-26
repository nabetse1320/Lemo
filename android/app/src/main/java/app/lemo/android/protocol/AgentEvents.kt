package app.lemo.android.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull

/** Json tolerante: el host puede añadir campos nuevos sin romper la app. */
internal val LemoJson = Json {
    ignoreUnknownKeys = true
    isLenient = false
}

/**
 * Sobre de cada mensaje SSE de GET /v1/agent/events. `seq` crece de uno en uno; `epoch` cambia si
 * el host reinicia. `sessionId` vacío = evento global (resync).
 */
@Serializable
data class AgentEnvelope(
    val seq: Long,
    val epoch: String,
    val sessionId: String = "",
    val at: Long = 0L,
    val event: JsonObject,
)

/** Un recuerdo tal como lo guarda el portátil. */
@Serializable
data class SavedMemory(val id: String, val text: String, val updatedAt: Long = 0L)

/** Eventos que llegan dentro del sobre, más los que crea la propia app. */
sealed interface AgentEvent {
    data class State(val state: String) : AgentEvent
    data class TextDelta(val text: String) : AgentEvent
    data class Progress(val text: String) : AgentEvent
    data class Action(val label: String) : AgentEvent
    /**
     * rest: lo que no llegó antes como MessagePart (null en hosts antiguos: entonces todo es nuevo).
     * more: terminó uno de un grupo y el turno sigue; el último lleva `text` con lo de todos.
     */
    data class MessageDone(val text: String, val rest: String? = null, val more: Boolean = false) : AgentEvent
    /** Un mensaje terminado mientras Lemo sigue trabajando: va en su propia burbuja. */
    data class MessagePart(val text: String) : AgentEvent
    /** kind "handoff": Lemo necesita que el usuario haga algo en el portátil (iniciar sesión, captcha…). */
    data class ApprovalRequest(val id: String, val summary: String, val kind: String = "", val choices: List<String> = emptyList()) : AgentEvent
    data class RemoteScreen(val dataUrl: String, val hostName: String, val width: Int, val height: Int) : AgentEvent
    data class ScreenTarget(val target: String, val label: String) : AgentEvent
    data class FileShared(val file: SharedFile) : AgentEvent
    data class ConversationReset(val reason: String) : AgentEvent
    data class Notice(val text: String) : AgentEvent

    /** Lemo guardó recuerdos por su cuenta (al resumir la principal). */
    data class MemoriesSaved(val items: List<SavedMemory>) : AgentEvent

    /** En un grupo, a quién le toca: lo que llegue hasta el siguiente es suyo. */
    data class SpeakerTurn(val who: Who) : AgentEvent

    /** Un mensaje entre bots, tal como queda guardado (ver Notices.kt). */
    data class BotMessage(val role: String, val text: String) : AgentEvent

    /** Los encargos en marcha en el portátil y lo que un bot hace para otro: la lista entera, cada vez que cambia algo. */
    data class Errands(val list: List<ErrandView>) : AgentEvent

    /** Mensajes en cola (por clientId) que ya le llegaron al modelo. */
    data class InterjectionRead(val ids: List<String>) : AgentEvent

    /** Mensajes en cola que no llegó a leer (se detuvo antes). */
    data class InterjectionDropped(val ids: List<String>) : AgentEvent
    data class Error(val message: String) : AgentEvent
    data class ApprovalResolved(val id: String, val allow: Boolean) : AgentEvent
    /** Formulario seguro: tarjeta de campos que rellena el usuario (Lemo no ve los ocultos). */
    data class SecureFormRequest(val form: PendingSecureForm) : AgentEvent
    data class SecureFormResolved(val id: String, val ok: Boolean) : AgentEvent
    data class SessionUpdated(val session: SessionSummary) : AgentEvent

    /** Aviso del host (p. ej. una tarea programada terminó). `taskId` es opcional. */
    data class Notification(val id: String, val title: String, val text: String, val taskId: String = "") : AgentEvent

    /** El cerebro pide una acción en este teléfono (herramienta phone). `deadline` en reloj del portátil. */
    data class PhoneRequestEvent(val id: String, val request: PhoneRequest?, val deadline: Long) : AgentEvent

    /** Se canceló una acción del teléfono (detenida o caducada). */
    data class PhoneCancel(val id: String) : AgentEvent

    /** Lemo usó end_call: la llamada de voz se cuelga al terminar de leer la respuesta (la despedida). */
    data object EndCall : AgentEvent

    /** Cambió la lista de tareas programadas (evento global, sessionId vacío): hay que recargarla. */
    data object TasksChanged : AgentEvent

    /** El PC escribió en una conversación sin fin (la del evento), o se borró un día: volver a pedirla. */
    data object MainChanged : AgentEvent

    /** Se creó, cambió o borró un bot o un grupo (evento global). */
    data object BotsChanged : AgentEvent

    /** El host no tiene el hueco del cliente en su búfer: recargar todo. */
    data object Resync : AgentEvent

    /** La app volvió a primer plano y reconectó: refrescar permisos y lista. */
    data object Resumed : AgentEvent

    data class Unknown(val type: String) : AgentEvent
}

/** Eventos que el portátil manda por FCM si el móvil no confirma que le llegaron (PUSH_EVENT_TYPES del host). */
internal val PUSH_ACK_TYPES = setOf("notification", "approval_request", "secure_form_request", "message_done", "error")

@Serializable
data class PushRegisterResponse(val available: Boolean)

/** Lee un mensaje SSE (`data:` con JSON de AgentEnvelope). Lanza excepción si no es válido. */
fun parseEnvelope(data: String): AgentEnvelope = LemoJson.decodeFromString(AgentEnvelope.serializer(), data)

/** Convierte el objeto `event` del sobre en un AgentEvent tipado. Nunca lanza: lo desconocido es Unknown. */
fun parseAgentEvent(obj: JsonObject): AgentEvent {
    val type = obj.str("type")
    return try {
        when (type) {
            "state" -> AgentEvent.State(obj.str("state"))
            "text_delta" -> AgentEvent.TextDelta(obj.str("text"))
            "progress" -> AgentEvent.Progress(obj.str("text"))
            "action" -> AgentEvent.Action(obj.str("label"))
            "message_done" -> AgentEvent.MessageDone(obj.str("text"), (obj["rest"] as? JsonPrimitive)?.contentOrNull, obj.bool("more"))
            "speaker" -> AgentEvent.SpeakerTurn(Who(obj.str("bot"), obj.str("name")))
            "message_part" -> AgentEvent.MessagePart(obj.str("text"))
            "approval_request" -> AgentEvent.ApprovalRequest(obj.str("id"), obj.str("summary"), obj.str("kind"),
                obj["choices"]?.let { LemoJson.decodeFromJsonElement<List<String>>(it) }.orEmpty())
            "remote_screen" -> AgentEvent.RemoteScreen(
                dataUrl = obj.str("dataUrl"),
                hostName = obj.str("hostName"),
                width = obj.int("width"),
                height = obj.int("height"),
            )
            "screen_target" -> AgentEvent.ScreenTarget(obj.str("target"), obj.str("label"))
            "file_shared" -> AgentEvent.FileShared(
                LemoJson.decodeFromJsonElement(SharedFile.serializer(), obj.getValue("file")),
            )
            "conversation_reset" -> AgentEvent.ConversationReset(obj.str("reason"))
            "notice" -> AgentEvent.Notice(obj.str("text"))
            "memories_saved" -> AgentEvent.MemoriesSaved(LemoJson.decodeFromJsonElement<List<SavedMemory>>(obj.getValue("items")))
            "bot_message" -> AgentEvent.BotMessage(obj.str("role"), obj.str("text"))
            "errands" -> AgentEvent.Errands(listOfNotNull(obj["list"], obj["bots"]).flatMap { LemoJson.decodeFromJsonElement<List<ErrandView>>(it) })
            "error" -> AgentEvent.Error(obj.str("message"))
            "approval_resolved" -> AgentEvent.ApprovalResolved(obj.str("id"), obj.bool("allow"))
            "session_updated" -> AgentEvent.SessionUpdated(
                LemoJson.decodeFromJsonElement(SessionSummary.serializer(), obj.getValue("session")),
            )
            "notification" -> AgentEvent.Notification(
                id = obj.str("id"),
                title = obj.str("title"),
                text = obj.str("text"),
                taskId = obj.str("taskId"),
            )
            "phone_request" -> AgentEvent.PhoneRequestEvent(
                id = obj.str("id"),
                request = (obj["request"] as? JsonObject)?.let { PhoneRequest.parse(it) },
                deadline = (obj["deadline"] as? JsonPrimitive)?.longOrNull ?: 0L,
            )
            "phone_cancel" -> AgentEvent.PhoneCancel(obj.str("id"))
            "secure_form_request" -> AgentEvent.SecureFormRequest(
                LemoJson.decodeFromJsonElement(PendingSecureForm.serializer(), obj),
            )
            "secure_form_resolved" -> AgentEvent.SecureFormResolved(obj.str("id"), obj.bool("ok"))
            "tasks_changed" -> AgentEvent.TasksChanged
            "main_changed" -> AgentEvent.MainChanged
            "bots_changed" -> AgentEvent.BotsChanged
            "end_call" -> AgentEvent.EndCall
            "interjection_read" -> AgentEvent.InterjectionRead(obj.strings("ids"))
            "interjection_dropped" -> AgentEvent.InterjectionDropped(obj.strings("ids"))
            "resync" -> AgentEvent.Resync
            else -> AgentEvent.Unknown(type)
        }
    } catch (e: Exception) {
        AgentEvent.Unknown(type)
    }
}

private fun JsonObject.strings(key: String): List<String> =
    (this[key] as? kotlinx.serialization.json.JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull } ?: emptyList()

private fun JsonObject.str(key: String): String =
    (this[key] as? JsonPrimitive)?.contentOrNull.orEmpty()

private fun JsonObject.int(key: String): Int =
    (this[key] as? JsonPrimitive)?.intOrNull ?: 0

private fun JsonObject.bool(key: String): Boolean =
    (this[key] as? JsonPrimitive)?.booleanOrNull ?: false
