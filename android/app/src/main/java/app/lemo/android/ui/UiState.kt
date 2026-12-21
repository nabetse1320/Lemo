package app.lemo.android.ui

import androidx.compose.ui.graphics.ImageBitmap
import app.lemo.android.data.ProbeResult
import app.lemo.android.files.SavedFile
import app.lemo.android.protocol.BrainStatus
import app.lemo.android.protocol.ScheduledTask
import app.lemo.android.protocol.SessionSummary
import app.lemo.android.protocol.SharedFile
import app.lemo.android.protocol.TaskRun

/** Pantallas de la app (navegación sencilla por estado). */
enum class Screen { Pairing, Sessions, Chat, Tasks, TaskDetail, Remote }

/** Lista de tareas programadas (pantalla Tareas). */
data class TasksUi(
    /** Ordenadas como en el escritorio: activas primero (por próxima ejecución), luego el resto. */
    val items: List<ScheduledTask> = emptyList(),
    /** Zona horaria del portátil (IANA, p. ej. America/Bogota); "" si aún no se sabe. */
    val timeZone: String = "",
    /** Hora local del portátil, "YYYY-MM-DDTHH:MM", tal como la dio el host. */
    val now: String = "",
    /** Reloj del portátil (epoch ms) en el momento de la última carga: base para relativeWhen. */
    val nowMs: Long = 0L,
    /** Carga en curso (también en los refrescos; la primera carga es con loaded = false). */
    val loading: Boolean = false,
    val loaded: Boolean = false,
    val error: String? = null,
    /** Tareas con una acción en curso (pausar, ejecutar, borrar): deshabilitar sus controles. */
    val busyIds: Set<String> = emptySet(),
)

/** Detalle de una tarea y su historial de ejecuciones. */
data class TaskDetailUi(
    /** Id de la tarea abierta; "" si no hay detalle abierto. */
    val taskId: String = "",
    /** La tarea según la última carga de la lista; null si todavía no se conoce. */
    val task: ScheduledTask? = null,
    /** Ejecuciones, más reciente primero. */
    val runs: List<TaskRun> = emptyList(),
    /** Carga en curso (también en los refrescos y en el sondeo de 5 s mientras algo se ejecuta). */
    val loading: Boolean = false,
    val loaded: Boolean = false,
    val error: String? = null,
    /** Ejecución con la tarjeta expandida (resumen y acciones); null si ninguna. */
    val expandedRunId: String? = null,
)

/** Formulario de emparejamiento. */
data class PairingUi(
    val address: String = "",
    val code: String = "",
    /** Sondeo en curso (GET /v1/ping). */
    val probing: Boolean = false,
    /** Huella obtenida del sondeo; el usuario la compara con la de Lemo en el PC. */
    val probe: ProbeResult? = null,
    val pairing: Boolean = false,
    val error: String? = null,
)

/** Lista de conversaciones. */
data class SessionsUi(
    val items: List<SessionSummary> = emptyList(),
    val refreshing: Boolean = false,
    val loaded: Boolean = false,
    val error: String? = null,
    /** Estado del cerebro del host (para el aviso "no está conectado a ChatGPT"). */
    val brain: BrainStatus? = null,
)

/** Estado de la descarga de un archivo compartido. */
sealed interface DownloadState {
    data object Idle : DownloadState

    /** Progreso de 0 a 1. */
    data class Running(val progress: Float) : DownloadState
    data class Saved(val file: SavedFile) : DownloadState
    data class Failed(val message: String) : DownloadState
}

data class FileItem(val id: String, val file: SharedFile, val download: DownloadState = DownloadState.Idle)

/** Elemento del historial de la conversación abierta. */
sealed interface ChatItem {
    val key: Long

    data class User(
        override val key: Long,
        val text: String,
        val attachments: List<Attachment> = emptyList(),
        /** Enviado mientras Lemo trabajaba: espera a que lo lea en su siguiente paso. */
        val queued: Boolean = false,
        /** Lemo se detuvo antes de leerlo. */
        val dropped: Boolean = false,
    ) : ChatItem

    /** Respuesta de Lemo; `streaming` mientras llegan fragmentos. */
    data class Lemo(
        override val key: Long,
        val text: String,
        val streaming: Boolean,
        val files: List<FileItem>,
    ) : ChatItem

    data class Error(override val key: Long, val text: String) : ChatItem

    /** Línea informativa centrada (aviso de reinicio, cambio de pantalla…). */
    data class Note(override val key: Long, val text: String) : ChatItem
}

/** Vista previa en vivo de la pantalla del host (remote_screen). */
data class ScreenPreview(
    val bitmap: ImageBitmap,
    val hostName: String,
    val width: Int,
    val height: Int,
    val expanded: Boolean = false,
)

/** Llamada de voz con Lemo: escucha, envía lo dicho y lee la respuesta, en bucle (como en el escritorio). */
data class CallUi(
    val active: Boolean = false,
    val status: String = "",
    /** Lemo está leyendo su respuesta: se muestra «Interrumpir». */
    val speaking: Boolean = false,
    /** Lo que va reconociendo mientras el usuario habla. */
    val heard: String = "",
)

/** Conversación abierta. `sessionId` null = conversación nueva. */
data class ChatUi(
    val sessionId: String? = null,
    val title: String = "Nueva conversación",
    val subtitle: String = "",
    val loading: Boolean = false,
    val items: List<ChatItem> = emptyList(),
    /** Lemo está respondiendo: muestra "Detener" en lugar de "Enviar". */
    val busy: Boolean = false,
    val status: String? = null,
    val input: String = "",
    /** Envío en curso (hasta recibir el id de la conversación). */
    val sending: Boolean = false,
    /** Archivos elegidos para el próximo mensaje. */
    val attachments: List<Attachment> = emptyList(),
    val listening: Boolean = false,
    val screen: ScreenPreview? = null,
    val screenDismissed: Boolean = false,
    /** Pantalla que controla Lemo ("host" o "pc"); para avisar de cambios. */
    val screenTarget: String? = null,
)

/** Archivo adjunto del chat: elegido para enviar o ya enviado (se sube a ~/Lemo/Recibidos en el portátil). */
data class Attachment(val key: Long, val uri: String, val name: String, val mime: String, val size: Long) {
    /** "image", "pdf", "audio", "video", "text" u "other" (como en shared/attachments.ts del escritorio). */
    val kind: String get() = attachmentKind(name, mime)
}

private val TEXT_EXTENSIONS = setOf(
    "txt", "md", "csv", "tsv", "json", "xml", "yaml", "yml", "toml", "ini", "log", "html", "htm", "css", "js",
    "ts", "kt", "kts", "py", "java", "c", "h", "cpp", "cs", "go", "rs", "sh", "sql", "srt", "vtt",
)

fun attachmentKind(name: String, mime: String): String {
    val m = mime.lowercase()
    val ext = name.substringAfterLast('.', "").lowercase()
    return when {
        m.startsWith("image/") -> "image"
        m == "application/pdf" || ext == "pdf" -> "pdf"
        m.startsWith("audio/") -> "audio"
        m.startsWith("video/") -> "video"
        m.startsWith("text/") || m == "application/json" || ext in TEXT_EXTENSIONS -> "text"
        else -> "other"
    }
}

private val KIND_NAMES = mapOf(
    "image" to "imágenes",
    "pdf" to "PDF",
    "audio" to "audios",
    "video" to "videos",
    "text" to "archivos de texto",
)

/**
 * Aviso si el modelo del portátil no puede recibir el adjunto (null = sí puede o no se sabe).
 * `supported` es BrainStatus.attachments. El archivo se envía igual: queda guardado en el portátil.
 */
fun attachmentWarning(attachment: Attachment, supported: List<String>?, model: String): String? {
    if (supported == null) return null
    val kind = attachment.kind
    if (kind in supported) return null
    val what = KIND_NAMES[kind] ?: return "El modelo no puede abrir este archivo; se guardará en el portátil."
    val who = if (model.isBlank()) "El modelo actual" else "El modelo actual ($model)"
    return "$who no permite $what; se guardará en el portátil sin que Lemo lo vea."
}

/** Tamaño en español: 512 B, 1,5 KB, 3 MB. */
fun formatSize(bytes: Long): String = when {
    bytes < 0 -> ""
    bytes < 1024 -> "$bytes B"
    bytes < 1024 * 1024 -> "${bytes / 1024} KB"
    else -> String.format(java.util.Locale("es"), "%.1f MB", bytes / (1024.0 * 1024.0))
}
