package app.lemo.android.ui

import app.lemo.android.data.LemoRepository
import app.lemo.android.data.SEARCH_QUERY_MAX
import app.lemo.android.data.SearchDoc
import app.lemo.android.data.foldQuery
import app.lemo.android.data.mergeSearch
import app.lemo.android.data.searchLocal
import app.lemo.android.net.LemoException
import app.lemo.android.protocol.SearchResult
import app.lemo.android.protocol.SessionSummary
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class SearchUi(
    val open: Boolean = false,
    val query: String = "",
    val results: List<SearchResult> = emptyList(),
    /** Todavía falta lo del portátil. */
    val searching: Boolean = false,
    /** El portátil no contestó (o es anterior): solo se buscó en lo guardado. */
    val localOnly: Boolean = false,
)

/**
 * Buscador de la lista: primero lo guardado en el móvil, al momento, y después lo completa el
 * portátil. La consulta no se guarda ni se registra.
 */
class SessionSearch(
    private val scope: CoroutineScope,
    private val repo: LemoRepository,
    private val list: () -> List<SessionSummary>,
) {
    private val _state = MutableStateFlow(SearchUi())
    val state: StateFlow<SearchUi> = _state.asStateFlow()

    /** Textos descifrados: solo en memoria y mientras el buscador está abierto. */
    private var docs: List<SearchDoc> = emptyList()

    /** La lista guardada: la de la pantalla puede llevar solo las primeras. */
    private var saved: List<SessionSummary> = emptyList()
    private var loading: Job? = null
    private var running: Job? = null

    fun open() {
        _state.value = SearchUi(open = true)
        loading?.cancel()
        loading = scope.launch {
            saved = repo.history.sessions()
            docs = repo.history.searchDocs()
            // Lo que se hubiera escrito mientras se descifraba.
            run(_state.value.query)
        }
    }

    fun close() {
        loading?.cancel()
        running?.cancel()
        docs = emptyList()
        saved = emptyList()
        _state.value = SearchUi()
    }

    fun onQuery(value: String) {
        val query = value.take(SEARCH_QUERY_MAX)
        if (query == _state.value.query) return
        _state.update { it.copy(query = query) }
        run(query)
    }

    private fun run(query: String) {
        running?.cancel()
        if (foldQuery(query).isEmpty()) {
            _state.update { it.copy(results = emptyList(), searching = false, localOnly = false) }
            return
        }
        val snapshot = docs
        val sessions = (list() + saved).distinctBy { it.id }
        running = scope.launch {
            val local = withContext(Dispatchers.Default) { searchLocal(query, sessions, snapshot) }
            _state.update { it.copy(results = local, searching = true, localOnly = false) }
            // Se espera a que deje de teclear.
            delay(REMOTE_DELAY_MS)
            val remote = try {
                repo.search(query.trim())
            } catch (e: LemoException) {
                null
            }
            _state.update {
                it.copy(results = mergeSearch(local, remote.orEmpty()), searching = false, localOnly = remote == null)
            }
        }
    }

    private companion object {
        const val REMOTE_DELAY_MS = 350L
    }
}
