package app.lemo.android.data

import app.lemo.android.protocol.AgentSessionsResponse
import app.lemo.android.protocol.AgentBotsResponse
import app.lemo.android.protocol.SessionSummary
import app.lemo.android.protocol.readSpeaker
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * La copia local en disco (HistoryCache), siempre fuera del hilo principal y de una en una. Los
 * fallos (disco lleno, clave perdida…) no llegan a la app: es solo una copia.
 */
class HistoryStore(
    private val scope: CoroutineScope,
    private val cache: HistoryCache,
    /** Portátil emparejado; null = ninguno (no se guarda nada). */
    private val hostId: () -> String?,
) {
    private val io = Dispatchers.IO.limitedParallelism(1)

    /** Sube al borrar la copia: lo pedido antes (quizá al portátil anterior) ya no se guarda. */
    private val generation = AtomicInteger()

    /** Se toma antes de pedir algo al portátil y se pasa al guardarlo. */
    fun ticket(): Int = generation.get()

    private suspend fun <T> use(ticket: Int = ticket(), block: (HistoryCache, String) -> T): T? = withContext(io) {
        val host = hostId()
        if (host == null || ticket != generation.get()) null else runCatching { block(cache, host) }.getOrNull()
    }

    suspend fun sessions(): List<SessionSummary> = use { c, host -> c.sessions(host) }.orEmpty()

    /** Los bots y los grupos. null: el portátil no tiene bots, o aún no se han pedido. */
    suspend fun bots(): AgentBotsResponse? = use { c, host -> c.bots(host) }

    suspend fun saveBots(ticket: Int, bots: AgentBotsResponse?) {
        use(ticket) { c, host -> c.saveBots(host, bots) }
    }

    suspend fun saveSessions(ticket: Int, page: AgentSessionsResponse, before: String?) {
        use(ticket) { c, host -> c.saveSessions(host, page, before) }
    }

    /** Para abrirla: cuenta como vista, también sin conexión. */
    suspend fun read(id: String): CachedConversation? = use { c, host ->
        c.read(host, id)?.also { c.touch(host, id, System.currentTimeMillis()) }
    }

    suspend fun write(ticket: Int, conversation: CachedConversation, viewed: Boolean) {
        use(ticket) { c, host -> c.write(host, conversation, if (viewed) System.currentTimeMillis() else 0L) }
    }

    suspend fun remove(id: String) {
        use { c, host -> c.remove(host, id) }
    }

    suspend fun missing(): List<String> = use { c, host -> c.missing(host) }.orEmpty()

    /** Lo que se puede buscar sin conexión. Se descifra de una en una: es lo que más tarda. */
    suspend fun searchDocs(): List<SearchDoc> {
        val ids = use { c, host -> c.ids(host) }.orEmpty()
        return ids.mapNotNull { id ->
            val detail = use { c, host -> c.read(host, id) }?.detail ?: return@mapNotNull null
            SearchDoc(detail.id, detail.title, detail.updatedAt, detail.messages.map { readSpeaker(it.text).second })
        }
    }

    fun clear() {
        generation.incrementAndGet()
        scope.launch(io) { runCatching { cache.clear() } }
    }
}
