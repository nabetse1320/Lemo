package app.lemo.android.data

import app.lemo.android.protocol.SearchResult
import app.lemo.android.protocol.SessionSummary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SearchTextTest {

    @Test
    fun foldsCaseAccentsAndSpaces() {
        assertEquals("cancion de arbol pina", foldText("Canción  de\nÁRBOL piña"))
    }

    @Test
    fun snippetKeepsOriginalTextAroundTheMatch() {
        val text = "a".repeat(100) + " La Canción\nfavorita " + "b".repeat(200)
        val snippet = snippetOf(text, foldQuery("cancion FAV"))!!
        assertTrue(snippet, snippet.startsWith("…") && snippet.endsWith("…"))
        assertTrue(snippet, snippet.contains("La Canción favorita"))
        assertTrue(snippet.length < 160)
        assertNull(snippetOf(text, "zzz"))
        // No parte emojis.
        val emoji = snippetOf("😀".repeat(60) + "hola" + "😀".repeat(60), "hola")!!
        assertTrue(emoji.none { it.isSurrogate() } || emoji.codePoints().allMatch { it != 0xD83D && it != 0xDE00 })
    }

    @Test
    fun searchesTitlesAndContentNewestFirst() {
        val list = listOf(
            SessionSummary("a", title = "Receta de PIÑA", updatedAt = 10),
            SessionSummary("b", title = "Otra", updatedAt = 30),
            SessionSummary("c", title = "Sin copia", updatedAt = 20),
        )
        val docs = listOf(
            SearchDoc("a", "viejo título", 10, listOf("nada")),
            SearchDoc("b", "Otra", 30, listOf("primera pina", "la última piña")),
        )
        val found = searchLocal("pina", list, docs)
        assertEquals(listOf("b", "a"), found.map { it.id })
        assertEquals("la última piña", found[0].snippet)
        assertEquals("", found[1].snippet)
        assertEquals(emptyList<SearchResult>(), searchLocal("   ", list, docs))
    }

    @Test
    fun capsResultsAndMergesRemote() {
        val many = (1..50).map { SessionSummary("s$it", title = "igual", updatedAt = it.toLong()) }
        assertEquals(SEARCH_RESULTS_MAX, searchLocal("igual", many, emptyList()).size)
        val merged = mergeSearch(
            listOf(SearchResult("a", "A", 1, "local"), SearchResult("b", "B", 3, "solo local")),
            listOf(SearchResult("a", "A2", 5, ""), SearchResult("c", "C", 2, "remoto")),
        )
        assertEquals(listOf("a", "b", "c"), merged.map { it.id })
        assertEquals("local", merged[0].snippet)
        assertEquals("A2", merged[0].title)
    }
}
