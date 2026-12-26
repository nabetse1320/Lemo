package app.lemo.android.data

import app.lemo.android.protocol.AgentBotsResponse
import app.lemo.android.protocol.AgentSessionsResponse
import app.lemo.android.protocol.BotEntry
import app.lemo.android.protocol.GroupEntry
import app.lemo.android.protocol.LemoJson
import app.lemo.android.protocol.SessionDetail
import app.lemo.android.protocol.SessionFileEntry
import app.lemo.android.protocol.SessionSummary
import app.lemo.android.protocol.isBotId
import app.lemo.android.protocol.isGroupId
import java.io.File
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable

/** Conversaciones guardadas, tamaño total y tamaño de cada una. */
const val CACHE_MAX_SESSIONS = 60
const val CACHE_MAX_BYTES = 12L * 1024 * 1024
const val CACHE_MAX_ENTRY_BYTES = 2L * 1024 * 1024

/** Cuántas de las más recientes se descargan solas: las que se ven al abrir la lista. */
const val PREFETCH_RECENT = SESSIONS_FIRST

/** Conversación completa tal como se vio por última vez, con sus archivos compartidos. */
@Serializable
data class CachedConversation(
    val detail: SessionDetail,
    val files: List<SessionFileEntry> = emptyList(),
    /** Solo en las que no se acaban: hay días anteriores a este. */
    val older: String? = null,
)

@Serializable
private data class CacheEntry(val id: String, val updatedAt: Long, val usedAt: Long, val bytes: Long)

@Serializable
private data class CacheIndex(
    val hostId: String = "",
    val sessions: List<SessionSummary> = emptyList(),
    val entries: List<CacheEntry> = emptyList(),
    /** null = el portátil no los tiene (versión anterior) o aún no se han pedido. */
    val bots: List<BotEntry>? = null,
    val groups: List<GroupEntry>? = null,
)

/**
 * Copia local cifrada de la lista y de las conversaciones: un índice y un archivo por conversación.
 * `seal`/`open` cifran (en la app, con la clave del Keystore). Un archivo dañado se ignora. No es
 * segura entre hilos: la usa HistoryStore desde uno solo. Puro, se prueba en la JVM.
 *
 * Al pasar un tope sale la que lleva más sin usarse: la fecha del último mensaje o la última vez
 * que se abrió, lo más reciente.
 */
class HistoryCache(
    private val dir: File,
    private val seal: (ByteArray) -> ByteArray,
    private val open: (ByteArray) -> ByteArray?,
    private val maxSessions: Int = CACHE_MAX_SESSIONS,
    private val maxBytes: Long = CACHE_MAX_BYTES,
    private val maxEntryBytes: Long = CACHE_MAX_ENTRY_BYTES,
) {
    private var index: CacheIndex? = null

    /** Las que no caben: no se vuelven a descargar solas mientras no cambien. */
    private val tooBig = HashMap<String, Long>()

    fun sessions(hostId: String): List<SessionSummary> = load(hostId).sessions

    fun bots(hostId: String): AgentBotsResponse? = load(hostId).let { saved -> saved.bots?.let { AgentBotsResponse(it, saved.groups) } }

    /** Los bots y los grupos del portátil. Lo guardado de uno que ya no está se borra. */
    fun saveBots(hostId: String, bots: AgentBotsResponse?) {
        val current = load(hostId)
        val alive = bots?.items.orEmpty().mapTo(HashSet()) { it.bot.id }
        bots?.groups.orEmpty().mapTo(alive) { it.group.id }
        val (kept, dropped) = current.entries.partition { !hasOwnList(it.id) || it.id in alive }
        dropped.forEach { fileOf(it.id)?.delete() }
        store(current.copy(bots = bots?.items, groups = bots?.groups, entries = kept))
    }

    /** Los bots y los grupos no van con las demás conversaciones. */
    private fun hasOwnList(id: String): Boolean = isBotId(id) || isGroupId(id)

    /** Una página del portátil (ver mergePage): lo que ya no trae se borró y sale también de la copia. */
    fun saveSessions(hostId: String, page: AgentSessionsResponse, before: String? = null) {
        val current = load(hostId)
        val sessions = mergePage(current.sessions, page, before)
        val alive = sessions.mapTo(HashSet()) { it.id }
        // Con la lista completa también sale lo que esté guardado y no figure en ella.
        val gone = current.sessions.mapNotNullTo(HashSet()) { s -> s.id.takeIf { it !in alive } }
        val (kept, dropped) = current.entries.partition {
            hasOwnList(it.id) || if (before == null && page.next == null) it.id in alive else it.id !in gone
        }
        dropped.forEach { fileOf(it.id)?.delete() }
        store(current.copy(sessions = sessions, entries = kept))
    }

    fun read(hostId: String, id: String): CachedConversation? {
        if (load(hostId).entries.none { it.id == id }) return null
        val file = fileOf(id) ?: return null
        return decode(file, CachedConversation.serializer())?.takeIf { it.detail.id == id }
    }

    /** Se abrió: sube en el orden de descarte. */
    fun touch(hostId: String, id: String, now: Long) {
        val current = load(hostId)
        if (current.entries.none { it.id == id }) return
        store(current.copy(entries = current.entries.map { if (it.id == id) it.copy(usedAt = now) else it }))
    }

    /** `usedAt` 0 = descargada sola: cuenta la fecha de su último mensaje. */
    fun write(hostId: String, conversation: CachedConversation, usedAt: Long = 0L) {
        val detail = conversation.detail
        val file = fileOf(detail.id) ?: return
        val current = load(hostId)
        val plain = LemoJson.encodeToString(CachedConversation.serializer(), conversation).toByteArray(Charsets.UTF_8)
        if (plain.size > maxEntryBytes) {
            // Mejor nada que una versión vieja.
            tooBig[detail.id] = detail.updatedAt
            remove(hostId, detail.id)
            return
        }
        val sealed = seal(plain)
        writeAtomic(file, sealed)
        val previous = current.entries.find { it.id == detail.id }
        val entry = CacheEntry(
            detail.id,
            detail.updatedAt,
            maxOf(usedAt, previous?.usedAt ?: 0L, detail.updatedAt),
            sealed.size.toLong(),
        )
        val ranked = (current.entries.filterNot { it.id == detail.id } + entry).sortedByDescending { it.usedAt }
        var total = 0L
        val kept = ArrayList<CacheEntry>()
        for (candidate in ranked) {
            if (kept.size >= maxSessions || total + candidate.bytes > maxBytes) {
                fileOf(candidate.id)?.delete()
                continue
            }
            total += candidate.bytes
            kept.add(candidate)
        }
        store(current.copy(entries = kept))
    }

    fun remove(hostId: String, id: String) {
        val current = load(hostId)
        fileOf(id)?.delete()
        store(
            current.copy(
                sessions = current.sessions.filterNot { it.id == id },
                entries = current.entries.filterNot { it.id == id },
                bots = current.bots?.filterNot { it.bot.id == id },
                groups = current.groups?.filterNot { it.group.id == id },
            ),
        )
    }

    /** Las recientes que faltan o cambiaron desde que se guardaron, de la más nueva a la más vieja. */
    fun missing(hostId: String, recent: Int = PREFETCH_RECENT): List<String> {
        val current = load(hostId)
        val saved = current.entries.associateBy { it.id }
        // Con la copia llena, una más vieja que todas las guardadas saldría nada más entrar.
        val floor = if (current.entries.size >= maxSessions) current.entries.minOf { it.usedAt } else Long.MIN_VALUE
        // Uno sin estrenar no tiene nada que guardar.
        val own = (current.bots.orEmpty().map { it.session } + current.groups.orEmpty().map { it.session }).filter { it.messageCount > 0 }
        return (current.sessions + own).sortedByDescending { it.updatedAt }
            .take(recent)
            .filter { s ->
                val entry = saved[s.id]
                if (entry != null) entry.updatedAt < s.updatedAt else s.updatedAt > floor && tooBig[s.id] != s.updatedAt
            }
            .map { it.id }
    }

    fun ids(hostId: String): List<String> = load(hostId).entries.sortedByDescending { it.usedAt }.map { it.id }

    /** Todo fuera (desemparejar o emparejar otro portátil). */
    fun clear() {
        dir.listFiles()?.forEach { it.delete() }
        tooBig.clear()
        index = null
    }

    private fun load(hostId: String): CacheIndex {
        index?.takeIf { it.hostId == hostId }?.let { return it }
        val file = File(dir, INDEX)
        val saved = if (file.isFile) decode(file, CacheIndex.serializer()) else null
        // De otro portátil o con el índice dañado: se empieza de cero.
        if (saved == null || saved.hostId != hostId) {
            clear()
            return CacheIndex(hostId).also { index = it }
        }
        val present = saved.entries.filter { fileOf(it.id)?.isFile == true }
        val names = present.map { "${it.id}$SUFFIX" }.toHashSet()
        dir.listFiles()?.filter { it.name != INDEX && it.name !in names }?.forEach { it.delete() }
        return saved.copy(entries = present).also { index = it }
    }

    private fun store(next: CacheIndex) {
        index = next
        writeAtomic(File(dir, INDEX), seal(LemoJson.encodeToString(CacheIndex.serializer(), next).toByteArray(Charsets.UTF_8)))
    }

    private fun <T> decode(file: File, serializer: KSerializer<T>): T? = runCatching {
        open(file.readBytes())?.let { LemoJson.decodeFromString(serializer, String(it, Charsets.UTF_8)) }
    }.getOrNull()

    private fun writeAtomic(file: File, bytes: ByteArray) {
        dir.mkdirs()
        val tmp = File(dir, file.name + ".tmp")
        tmp.writeBytes(bytes)
        if (!tmp.renameTo(file)) {
            file.delete()
            if (!tmp.renameTo(file)) tmp.delete()
        }
    }

    /** null si el id no sirve como nombre de archivo (viene del portátil). */
    private fun fileOf(id: String): File? = if (ID.matches(id)) File(dir, "$id$SUFFIX") else null

    private companion object {
        const val INDEX = "indice.bin"
        const val SUFFIX = ".conv"
        val ID = Regex("[A-Za-z0-9_-]{1,64}")
    }
}
