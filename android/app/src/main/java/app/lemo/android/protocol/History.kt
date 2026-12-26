package app.lemo.android.protocol

import kotlinx.serialization.Serializable

// Historial: archivos compartidos y búsqueda (ver src/shared/host-protocol.ts). Puro, sin Android.

/** Un archivo que compartió Lemo y cuándo (reloj del portátil, como los `at` de los mensajes). */
@Serializable
data class SessionFileEntry(val file: SharedFile, val at: Long = 0L)

/** GET /v1/agent/sessions/:id/files */
@Serializable
data class SessionFilesResponse(val items: List<SessionFileEntry> = emptyList())

/** Una conversación encontrada; `snippet` vacío = solo coincide el título. */
@Serializable
data class SearchResult(
    val id: String,
    val title: String = "",
    val updatedAt: Long = 0L,
    val snippet: String = "",
)

/** POST /v1/agent/search */
@Serializable
data class SearchResponse(val items: List<SearchResult> = emptyList())

/** Un mensaje del historial con los archivos que cuelgan de él. */
data class HistoryEntry(val role: String, val text: String, val files: List<SharedFile> = emptyList())

/**
 * Cuelga cada archivo del mensaje de Lemo que corresponde por hora: la primera respuesta posterior.
 * Si antes de ella hay un mensaje del usuario (la petición falló o Lemo aún no ha contestado), el
 * archivo va en un globo propio de Lemo en su sitio, para no atribuirlo a otra petición.
 */
fun mergeHistory(turns: List<SessionTurn>, files: List<SessionFileEntry>): List<HistoryEntry> {
    val onTurn = HashMap<Int, MutableList<SharedFile>>()
    // Globos solo de archivos, antes del mensaje de ese índice (turns.size = al final).
    val alone = HashMap<Int, MutableList<SharedFile>>()
    val seen = HashSet<String>()
    var next = 0
    for (entry in files.sortedBy { it.at }) {
        if (!seen.add(entry.file.id)) continue
        while (next < turns.size && turns[next].at < entry.at) next++
        val target = turns.getOrNull(next)
        // Lo que contesta otro bot puede traer archivos.
        val map = if (target != null && (target.role != "user" || readNotice(target) != null)) onTurn else alone
        map.getOrPut(next) { mutableListOf() }.add(entry.file)
    }
    return buildList {
        for (i in 0..turns.size) {
            alone[i]?.let { add(HistoryEntry("assistant", "", it)) }
            val turn = turns.getOrNull(i) ?: continue
            add(HistoryEntry(turn.role, turn.text, onTurn[i].orEmpty()))
        }
    }
}

/** Un adjunto tal como queda en el historial: su nombre y su tamaño aproximado. */
data class SentAttachment(val name: String, val size: Long)

private val ATTACHMENT_LINE = Regex("""📎 (.+) \((\d+(?:,\d+)?) (B|KB|MB)\)(?: · en el (?:portátil|PC): .+)?""")

/**
 * Separa lo que escribió el usuario de las líneas de sus adjuntos, que el portátil guarda al final
 * del mensaje («📎 foto.jpg (1,2 MB) · en el portátil: ~/Lemo/…», attachmentsSummary en src/shared/attachments.ts).
 */
fun splitAttachments(text: String): Pair<String, List<SentAttachment>> {
    val lines = text.lines()
    val found = lines.takeLastWhile { ATTACHMENT_LINE.matches(it) }.map { line ->
        val (name, amount, unit) = ATTACHMENT_LINE.matchEntire(line)!!.destructured
        val scale = when (unit) { "MB" -> 1024.0 * 1024; "KB" -> 1024.0; else -> 1.0 }
        SentAttachment(name, (amount.replace(',', '.').toDouble() * scale).toLong())
    }
    return if (found.isEmpty()) text to found else lines.dropLast(found.size).joinToString("\n").trimEnd() to found
}
