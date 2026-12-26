package app.lemo.android.protocol

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

// Protocolo de Lemo Host (ver src/shared/host-protocol.ts del escritorio).
// Este archivo es puro (sin Android): se prueba en la JVM.

const val HOST_DEFAULT_PORT = 47821

/** Versión del protocolo que entiende esta app. Un host con una versión mayor se rechaza. */
const val HOST_PROTOCOL_VERSION = 1

/** Longitud del código de emparejamiento, sin guiones. */
const val PAIR_CODE_LENGTH = 8

/** Normaliza un código tecleado: "k7q2-9xma" -> "K7Q29XMA". */
fun normalizePairCode(code: String): String = code.uppercase().replace(Regex("[^0-9A-Z]"), "")

/** Huella SHA-256 del certificado en formato "AB:CD:…" (32 bytes en mayúsculas). */
fun formatFingerprint(sha256: ByteArray): String =
    sha256.joinToString(":") { String.format("%02X", it.toInt() and 0xFF) }

/** Huella corta para comparar a simple vista: los 6 primeros bytes ("AB:CD:EF:01:23:45"). */
fun fingerprintShort(fingerprint: String): String =
    fingerprint.uppercase().split(':').take(6).joinToString(":")

/** Dirección del portátil tecleada por el usuario (IP o nombre, puerto opcional). */
data class HostAddress(val host: String, val port: Int = HOST_DEFAULT_PORT) {
    val baseUrl: String
        get() = if (host.contains(':')) "https://[$host]:$port" else "https://$host:$port"

    override fun toString(): String = if (host.contains(':')) "[$host]:$port" else "$host:$port"
}

/**
 * Interpreta lo que escribe el usuario: "192.168.1.20", "192.168.1.20:47821", "https://lemo.local/".
 * Devuelve null si no es una dirección válida.
 */
fun parseHostAddress(input: String): HostAddress? {
    val text = input.trim().removePrefix("https://").removePrefix("http://").substringBefore('/').trim()
    if (text.isEmpty() || text.any { it.isWhitespace() }) return null

    val colons = text.count { it == ':' }
    return when {
        // host:puerto (un solo ':' => no es IPv6)
        colons == 1 -> {
            val host = text.substringBefore(':')
            val port = text.substringAfter(':').toIntOrNull()?.takeIf { it in 1..65535 } ?: return null
            if (host.isEmpty()) null else HostAddress(host, port)
        }
        // [IPv6]:puerto o [IPv6]
        text.startsWith('[') && text.contains(']') -> {
            val host = text.substringAfter('[').substringBefore(']')
            val rest = text.substringAfter(']')
            val port = if (rest.isEmpty()) {
                HOST_DEFAULT_PORT
            } else {
                rest.removePrefix(":").toIntOrNull()?.takeIf { it in 1..65535 } ?: return null
            }
            if (host.isEmpty()) null else HostAddress(host, port)
        }
        // Sin puerto (o IPv6 sin corchetes)
        else -> HostAddress(text, HOST_DEFAULT_PORT)
    }
}

/** Respuesta de GET /v1/ping (sin autenticación). */
@Serializable
data class PingResponse(
    val app: String = "",
    val protocol: Int = 0,
    val version: String = "",
    val hostId: String = "",
    val hostName: String = "",
)

/** Respuesta de POST /v1/pair. */
@Serializable
data class PairResponse(
    val token: String,
    val deviceId: String = "",
    val hostId: String = "",
    val hostName: String = "",
)

@Serializable
data class PairRequest(val code: String, val deviceName: String)

/** Respuesta de GET /v1/addresses (con Bearer): IPv4 actuales del portátil, primero la red local. */
@Serializable
data class AddressesResponse(val addresses: List<String> = emptyList(), val port: Int = 0)

/** Error con el formato del host: { error, message (en español) }. */
@Serializable
data class ErrorResponse(val error: String = "", val message: String = "")

/** Campo de un formulario seguro (herramienta secure_form). kind: text, email, password o code. */
@Serializable
data class SecureFormField(
    val name: String = "",
    val label: String = "",
    val kind: String = "text",
    /** Lemo no ve el valor: solo un marcador que sustituye al escribir. */
    val secret: Boolean = false,
)

/** Formulario seguro pendiente (evento secure_form_request o BrainStatus.secureForms). Nunca lleva valores. */
@Serializable
data class PendingSecureForm(
    val id: String = "",
    val sessionId: String = "",
    val title: String = "",
    val reason: String = "",
    val site: String = "",
    val fields: List<SecureFormField> = emptyList(),
    val at: Long = 0L,
    val deadline: Long = 0L,
)

/** Respuesta de POST /v1/agent/phone/secret: el texto de un type de formulario seguro. */
@Serializable
data class PhoneSecretResponse(val text: String = "", val password: Boolean = false)

/** Permiso pendiente de BrainStatus.approvals. */
@Serializable
data class PendingApproval(
    val id: String,
    val sessionId: String = "",
    val summary: String = "",
    val at: Long = 0L,
    /** "handoff": el usuario tiene que hacer algo en el portátil; "" = permiso normal. */
    val kind: String = "",
    val choices: List<String> = emptyList(),
) {
    val isHandoff: Boolean get() = kind == "handoff"
}

@Serializable
data class BrainModel(val id: String, val label: String, val efforts: List<String> = emptyList(), val vision: Boolean? = null)

@Serializable
data class BrainModels(val models: List<BrainModel>)

@Serializable
data class BrainProvider(
    val id: String,
    val label: String,
    val model: String,
    val efforts: List<String>,
    val effort: String = "auto",
)

@Serializable
data class BrainAi(
    val providers: List<BrainProvider>,
    val effort: String,
    val override: Boolean,
    /** Tope de contexto en tokens (0 = el máximo del modelo); null en hosts antiguos. */
    val contextLimit: Long? = null,
    /** Ventana máxima del modelo activo. */
    val contextMax: Long? = null,
)

/** Estado del cerebro del host (GET /v1/brain/status). */
@Serializable
data class BrainStatus(
    val connectedProviders: List<String>? = null,
    val ai: BrainAi? = null,
    val configured: Boolean = false,
    val provider: String = "",
    val model: String = "",
    val account: String? = null,
    val reason: String? = null,
    val busy: List<String> = emptyList(),
    val approvals: List<PendingApproval> = emptyList(),
    /** Formularios seguros pendientes; null en hosts antiguos. */
    val secureForms: List<PendingSecureForm>? = null,
    /** Clases de adjunto que admite el modelo ("image", "pdf", "audio", "video", "text"); null en hosts antiguos. */
    val attachments: List<String>? = null,
    /** Encargos en marcha en el portátil; null en hosts antiguos. */
    val errands: List<ErrandView>? = null,
    /** Lo que un bot hace para otro en el portátil; null en hosts antiguos. */
    val botWork: List<ErrandView>? = null,
)

/** Respuesta de PUT /v1/agent/upload: dónde quedó guardado el adjunto en el portátil. */
@Serializable
data class AgentUploadResponse(val path: String, val name: String = "", val size: Long = 0L)

/** Resumen de una conversación (GET /v1/agent/sessions). */
@Serializable
data class SessionSummary(
    val id: String,
    val title: String = "",
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L,
    val messageCount: Int = 0,
    val provider: String = "",
    val model: String = "",
    /** Principio del último mensaje; null en hosts antiguos. */
    val preview: String? = null,
)

/** La lista de conversaciones, o una página de ella. */
@Serializable
data class AgentSessionsResponse(
    val items: List<SessionSummary> = emptyList(),
    /** Cursor de la página siguiente («<updatedAt>.<id>»); null = no quedan más, o un host antiguo, que las manda todas. */
    val next: String? = null,
)

/** Respuesta de POST /v1/agent/send (202): la conversación a la que va el mensaje. */
@Serializable
data class AgentSendResponse(
    val sessionId: String,
    /** true: Lemo estaba trabajando y el mensaje quedó en cola (lo lee en su siguiente paso). */
    val queued: Boolean = false,
)

/** Un turno de una conversación completa (GET /v1/c/sessions/:id). */
@Serializable
data class SessionTurn(val role: String, val text: String = "", val at: Long = 0L)

/** Conversación completa (GET /v1/c/sessions/:id). */
@Serializable
data class SessionDetail(
    val id: String,
    val title: String = "",
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L,
    val provider: String = "",
    val model: String = "",
    val messages: List<SessionTurn> = emptyList(),
)

/** Archivo compartido por Lemo en la respuesta (evento file_shared). */
@Serializable
data class SharedFile(
    val id: String,
    val name: String,
    val size: Long = 0L,
    /** "host" si el archivo está en el portátil; "pc" si está en el escritorio. */
    val machine: String = "host",
    /** Ruta absoluta en el equipo de origen: se usa para GET /v1/tools/download?path=. */
    val path: String,
    val hostName: String? = null,
    // Opcionales, para la vista previa (un portátil anterior no los manda).
    val mime: String? = null,
    val width: Int? = null,
    val height: Int? = null,
    /** Pie de la imagen que mostró Lemo. */
    val caption: String? = null,
)

// ---------- Tareas programadas y avisos (fase 5) ----------

/**
 * Horario de una tarea. Es una sola clase con campos opcionales (no una jerarquía) para que un tipo
 * nuevo del host no rompa la lista: `kind` es once, daily, interval… y lo demás depende de él.
 * - once: `at` = "YYYY-MM-DDTHH:MM" (hora local del portátil).
 * - daily: `time` = "HH:MM"; `days` opcional (0 = domingo … 6 = sábado).
 * - interval: `minutes`.
 * - watch: se activa cuando pasa algo (`watch` = web, folder, file o process; `target`, `when`, `text`), y
 *   el portátil mira cada `minutes`. Con `once`, solo la primera vez.
 */
@Serializable
data class TaskSchedule(
    val kind: String = "",
    val at: String? = null,
    val time: String? = null,
    val days: List<Int>? = null,
    val minutes: Int? = null,
    val watch: String? = null,
    val target: String? = null,
    @SerialName("when") val event: String? = null,
    val text: String? = null,
    val once: Boolean? = null,
)

/** Cómo va una vigilancia activa. */
@Serializable
data class WatchStatus(
    /** Última vez que miró (epoch ms) o null si aún no. */
    val checkedAt: Long? = null,
    /** Motivo en español si no pudo mirar. */
    val error: String? = null,
)

/** Tarea programada (GET /v1/tasks). Los estados van como texto para tolerar valores nuevos. */
@Serializable
data class ScheduledTask(
    val id: String,
    val title: String = "",
    val prompt: String = "",
    /** Id del bot que la hace. Sin él, Lemo. */
    val bot: String? = null,
    val schedule: TaskSchedule = TaskSchedule(),
    /** "auto" (solo si hay algo que contar) o "always". */
    val notify: String = "auto",
    val enabled: Boolean = true,
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L,
    /** Próxima ejecución (epoch ms) o null si está en pausa o ya se hizo. */
    val nextRunAt: Long? = null,
    val lastRunAt: Long? = null,
    /** "ok", "error", "skipped" o null. */
    val lastStatus: String? = null,
    /** Motivo en español si lastStatus es error o skipped. */
    val lastError: String? = null,
    /** Conversación de la tarea (null hasta la primera ejecución). */
    val sessionId: String? = null,
    val running: Boolean = false,
    /** Solo en vigilancias activas. */
    val watch: WatchStatus? = null,
)

/** Respuesta de GET /v1/tasks. `timeZone` (IANA) y `now` ("YYYY-MM-DDTHH:MM") son la hora del portátil. */
@Serializable
data class TasksResponse(
    val items: List<ScheduledTask> = emptyList(),
    val timeZone: String = "",
    val now: String = "",
    val weekday: Int = 0,
)

/** Cuerpo de PATCH /v1/tasks/:id. Solo se envía lo que está puesto (un null no se escribe). */
@Serializable
data class TaskPatch(val enabled: Boolean? = null) {
    fun toJson(): String = LemoJson.encodeToString(serializer(), this)
}

/** Respuesta de POST /v1/tasks/:id/run: la conversación donde queda la ejecución. */
@Serializable
data class TaskRunStarted(val sessionId: String = "")

// ---------- Historial de ejecuciones (fase 6) ----------

/** Captura de una ejecución. Se pide con GET /v1/tasks/:id/runs/:runId/shots/:n (image/jpeg). */
@Serializable
data class TaskRunShot(
    /** Índice estable dentro de la ejecución; puede tener huecos. */
    val n: Int,
    val at: Long = 0L,
    /** Lo que estaba haciendo Lemo, p. ej. «Abriendo example.com». */
    val label: String = "",
    val width: Int = 0,
    val height: Int = 0,
)

/** Una ejecución de una tarea. `status` es "running" mientras se ejecuta. */
@Serializable
data class TaskRun(
    val id: String,
    val taskId: String = "",
    /** "scheduled" (por horario), "manual" (Ejecutar ahora) o "event" (una vigilancia que se activó). */
    val trigger: String = "scheduled",
    val startedAt: Long = 0L,
    /** null mientras se ejecuta. */
    val endedAt: Long? = null,
    /** "running", "ok", "error" o "skipped". */
    val status: String = "",
    /** Resumen en español (máx. 400 caracteres). */
    val summary: String = "",
    /** true si se envió un aviso al móvil en esta ejecución. */
    val notified: Boolean = false,
    val sessionId: String? = null,
    val actions: List<String> = emptyList(),
    val shots: List<TaskRunShot> = emptyList(),
)

/** Respuesta de GET /v1/tasks/:id/runs (más reciente primero). */
@Serializable
data class TaskRunsResponse(val items: List<TaskRun> = emptyList())

// ---------- Pantalla del portátil (control remoto desde el móvil) ----------

/** Imagen de POST /v1/screen/action (screenshot): JPEG en base64 y su tamaño en píxeles. */
@Serializable
data class ScreenImage(
    val data: String = "",
    val mediaType: String = "image/jpeg",
    val width: Int = 0,
    val height: Int = 0,
)

/** Respuesta de POST /v1/screen/action. Las coordenadas de las acciones van en píxeles de la última captura. */
@Serializable
data class ScreenActionResponse(
    val text: String? = null,
    val image: ScreenImage? = null,
)
