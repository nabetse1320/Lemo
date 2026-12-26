package app.lemo.android.data

import app.lemo.android.protocol.AgentSessionsResponse
import app.lemo.android.protocol.SessionSummary
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Conversaciones que se ven al abrir la lista y las que añade cada «Ver más». */
const val SESSIONS_FIRST = 10
const val SESSIONS_MORE = 20

/** Lo más que se pide de una vez (el tope del portátil). */
private const val PAGE_MAX = 100

/** Más reciente primero; con la misma fecha, por id. Es el orden de las páginas del portátil. */
val SESSION_ORDER: Comparator<SessionSummary> = compareByDescending<SessionSummary> { it.updatedAt }.thenBy { it.id }

/** La posición de un cursor del portátil («<updatedAt>.<id>»); null si no se entiende. */
private fun positionOf(cursor: String): SessionSummary? {
    val dot = cursor.lastIndexOf('.')
    if (dot <= 0) return null
    return SessionSummary(id = cursor.substring(dot + 1), updatedAt = cursor.substring(0, dot).toLongOrNull() ?: return null)
}

/**
 * Pone una página del portátil sobre lo que ya se sabía. La página manda en su tramo (lo que ya no
 * trae se borró); lo más viejo, que aún no se ha vuelto a pedir, se queda. `before`: su cursor.
 */
fun mergePage(known: List<SessionSummary>, page: AgentSessionsResponse, before: String? = null): List<SessionSummary> {
    val current = known.associateBy { it.id }
    val fresh = page.items.map { item -> current[item.id]?.takeIf { it.updatedAt > item.updatedAt } ?: item }
    val ids = fresh.mapTo(HashSet()) { it.id }
    val from = before?.let(::positionOf)
    val to = page.next?.let(::positionOf)
    // Con un cursor que no se entiende no se sabe el tramo: no se quita nada.
    val readable = (before == null || from != null) && (page.next == null || to != null)
    val kept = known.filter { s ->
        s.id !in ids && (!readable || (from != null && SESSION_ORDER.compare(s, from) <= 0) || (to != null && SESSION_ORDER.compare(s, to) > 0))
    }
    return (fresh + kept).sortedWith(SESSION_ORDER)
}

data class SessionPages(
    /** Todas las que se conocen, aunque no se vean todavía. */
    val items: List<SessionSummary> = emptyList(),
    val visible: Int = SESSIONS_FIRST,
    /** Hasta dónde ha confirmado el portátil la lista; null = no quedan más (o aún no se ha pedido). */
    val next: String? = null,
    val loadingMore: Boolean = false,
) {
    val shown: List<SessionSummary> get() = items.take(visible)
    val hasMore: Boolean get() = items.size > visible || next != null
}

/**
 * La lista de conversaciones por páginas: se ven [SESSIONS_FIRST] y «Ver más» trae [SESSIONS_MORE] más
 * del portátil. Lo que ya se conocía (la copia guardada) sale al momento. Un portátil anterior la
 * manda entera: entonces «Ver más» solo la va enseñando. Puro, se prueba en la JVM.
 */
class SessionPager(private val fetch: suspend (limit: Int, before: String?) -> AgentSessionsResponse) {
    private val _state = MutableStateFlow(SessionPages())
    val state: StateFlow<SessionPages> = _state.asStateFlow()

    private val mutex = Mutex()

    /** Cambia al empezar de cero: lo que se pidió antes (quizá a otro portátil) ya no vale. */
    @Volatile
    private var epoch = 0

    fun reset() {
        epoch++
        _state.value = SessionPages()
    }

    /** La copia guardada, mientras no se sepa nada mejor. */
    fun showSaved(saved: List<SessionSummary>) {
        _state.update { if (it.items.isEmpty()) it.copy(items = saved.sortedWith(SESSION_ORDER)) else it }
    }

    /** Aviso del portátil: cambió una conversación (o es nueva). */
    fun put(session: SessionSummary) {
        _state.update { st -> st.copy(items = (st.items.filterNot { it.id == session.id } + session).sortedWith(SESSION_ORDER)) }
    }

    fun remove(id: String) {
        _state.update { st -> st.copy(items = st.items.filterNot { it.id == id }) }
    }

    /** Vuelve a pedir lo que se está viendo. */
    suspend fun refresh() = mutex.withLock { load(null) }

    /** «Ver más». Si falla, el botón sigue ahí para reintentar. */
    suspend fun more() {
        val before = _state.value
        if (before.loadingMore || !before.hasMore) return
        _state.update { it.copy(visible = it.visible + SESSIONS_MORE, loadingMore = it.next != null) }
        if (before.next == null) return
        val mine = epoch
        try {
            // Si se está refrescando, ese refresco ya puede traer lo que falta.
            mutex.withLock { _state.value.next?.let { if (mine == epoch) load(it) } }
        } catch (e: Throwable) {
            // Se queda lo que se pudo enseñar de la copia.
            if (mine == epoch) _state.update { it.copy(visible = it.items.size.coerceIn(before.visible, it.visible.coerceAtLeast(before.visible))) }
            throw e
        } finally {
            if (mine == epoch) _state.update { it.copy(loadingMore = false) }
        }
    }

    /** Pide páginas desde `start` hasta cubrir lo que se ve. */
    private suspend fun load(start: String?) {
        val mine = epoch
        var cursor = start
        while (true) {
            val from = cursor
            val covered = cursor?.let(::positionOf)?.let { to -> _state.value.items.count { SESSION_ORDER.compare(it, to) <= 0 } } ?: 0
            val missing = _state.value.visible - covered
            if (cursor != null && missing <= 0) return
            val page = fetch(missing.coerceIn(1, PAGE_MAX), cursor)
            if (mine != epoch) return
            // Un cursor que no se entiende o no avanza dejaría el bucle dando vueltas.
            val next = page.next?.takeIf { it != from && positionOf(it) != null }
            _state.update { it.copy(items = mergePage(it.items, page, from), next = next) }
            cursor = next ?: return
        }
    }
}
