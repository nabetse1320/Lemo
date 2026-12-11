package app.lemo.android.ui

import androidx.compose.ui.graphics.ImageBitmap
import app.lemo.android.data.ProbeResult
import app.lemo.android.files.SavedFile
import app.lemo.android.protocol.BrainStatus
import app.lemo.android.protocol.SessionSummary
import app.lemo.android.protocol.SharedFile

/** Pantallas de la app (navegación sencilla por estado). */
enum class Screen { Pairing, Sessions, Chat }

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

    data class User(override val key: Long, val text: String) : ChatItem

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
    val listening: Boolean = false,
    val screen: ScreenPreview? = null,
    val screenDismissed: Boolean = false,
    /** Pantalla que controla Lemo ("host" o "pc"); para avisar de cambios. */
    val screenTarget: String? = null,
)
