package app.lemo.android.data

import app.lemo.android.protocol.SearchResult
import app.lemo.android.protocol.SessionSummary
import java.text.Normalizer

// Búsqueda en la copia local, igual que la del portátil (src/host/search.ts). Puro: se prueba en la JVM.

const val SEARCH_QUERY_MAX = 200
const val SEARCH_RESULTS_MAX = 30
private const val SNIPPET_BEFORE = 40
private const val SNIPPET_AFTER = 90

/** Lo que se busca de una conversación guardada en el móvil; `texts`, del más antiguo al más nuevo. */
data class SearchDoc(val id: String, val title: String, val updatedAt: Long, val texts: List<String>) {
    /** Se calcula una vez: en cada tecla solo se compara. */
    internal val foldedTexts: List<String> by lazy { texts.map(::foldText) }
}

private val MARKS = Regex("\\p{M}+")
private val SPACES = Regex("[\\s\\u00A0]+")

/** Minúsculas, sin tildes y con los espacios (y saltos de línea) reducidos a uno. */
fun foldText(text: String): String {
    val plain = if (text.all { it.code < 128 }) text else Normalizer.normalize(text, Normalizer.Form.NFD).replace(MARKS, "")
    return plain.lowercase().replace('ς', 'σ').replace(SPACES, " ")
}

fun foldQuery(query: String): String = foldText(query.take(SEARCH_QUERY_MAX)).trim()

/** Fragmento de `text` alrededor de la primera aparición de `needle` (ya normalizado), o null. */
fun snippetOf(text: String, needle: String): String? {
    if (needle.isEmpty() || !foldText(text).contains(needle)) return null
    // Solo para el texto que coincide: de cada posición normalizada a su posición original.
    val folded = StringBuilder()
    val from = ArrayList<Int>()
    val to = ArrayList<Int>()
    var at = 0
    while (at < text.length) {
        val width = Character.charCount(text.codePointAt(at))
        var part = foldText(text.substring(at, at + width))
        if (part == " " && folded.endsWith(" ")) part = ""
        repeat(part.length) {
            from.add(at)
            to.add(at + width)
        }
        folded.append(part)
        at += width
    }
    val hit = folded.indexOf(needle)
    if (hit < 0) return null
    var start = (from[hit] - SNIPPET_BEFORE).coerceAtLeast(0)
    var end = (to[hit + needle.length - 1] + SNIPPET_AFTER).coerceAtMost(text.length)
    // Sin partir un par sustituto (emojis).
    if (start > 0 && text[start].isLowSurrogate()) start--
    if (end < text.length && text[end].isLowSurrogate()) end++
    val body = text.substring(start, end).replace(SPACES, " ").trim()
    return (if (start > 0) "…" else "") + body + (if (end < text.length) "…" else "")
}

/**
 * Busca por título (en toda la lista conocida) y por contenido (en lo guardado). El título y la fecha
 * de la lista mandan sobre los de la copia.
 */
fun searchLocal(query: String, list: List<SessionSummary>, docs: List<SearchDoc>): List<SearchResult> {
    val needle = foldQuery(query)
    if (needle.isEmpty()) return emptyList()
    val byId = docs.associateBy { it.id }
    val known = list.map { it.id }.toHashSet()
    val all = list.map { Triple(it.id, it.title, it.updatedAt) } +
        docs.filter { it.id !in known }.map { Triple(it.id, it.title, it.updatedAt) }
    val out = ArrayList<SearchResult>()
    for ((id, title, updatedAt) in all.sortedByDescending { it.third }) {
        val doc = byId[id]
        // El fragmento sale del mensaje más reciente que lo contenga.
        val hit = doc?.foldedTexts?.indexOfLast { it.contains(needle) } ?: -1
        val snippet = if (hit >= 0) snippetOf(doc!!.texts[hit], needle) else null
        if (snippet == null && !foldText(title).contains(needle)) continue
        out.add(SearchResult(id, title, updatedAt, snippet.orEmpty()))
        if (out.size >= SEARCH_RESULTS_MAX) break
    }
    return out
}

/** Une lo local (inmediato) con lo del portátil, que conoce las conversaciones que el móvil no guardó. */
fun mergeSearch(local: List<SearchResult>, remote: List<SearchResult>): List<SearchResult> {
    val merged = LinkedHashMap<String, SearchResult>()
    local.forEach { merged[it.id] = it }
    for (result in remote) {
        val mine = merged[result.id]
        merged[result.id] = if (mine != null && result.snippet.isEmpty()) result.copy(snippet = mine.snippet) else result
    }
    return merged.values.sortedByDescending { it.updatedAt }.take(SEARCH_RESULTS_MAX)
}
