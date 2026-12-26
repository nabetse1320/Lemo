package app.lemo.android.ui

import app.lemo.android.data.foldQuery
import app.lemo.android.data.foldText

// Los fragmentos de la búsqueda salen del texto tal cual: aquí se les quita el Markdown para leerlos.

private val MARKDOWN = listOf(
    // Cercas de código (con su lenguaje) y código suelto.
    Regex("```[\\w+-]*") to "",
    Regex("`") to "",
    // Imágenes y enlaces: queda el texto. Un fragmento puede cortar la dirección.
    Regex("!?\\[([^\\]]*)]\\([^)\\s…]*\\)?") to "$1",
    Regex("\\*\\*") to "",
    // Títulos y citas: el fragmento va en una sola línea, así que pueden estar en medio.
    Regex("(^|…|\\s)#{1,6}\\s+") to "$1",
    Regex("(^|…)\\s*>\\s") to "$1",
)

private val SPACES = Regex("\\s{2,}")

/** El fragmento sin marcas; si al quitarlas desaparece lo buscado (era una de ellas), tal cual. */
fun cleanSnippet(snippet: String, query: String): String {
    val clean = MARKDOWN.fold(snippet) { text, (mark, keep) -> mark.replace(text, keep) }
        .replace(SPACES, " ")
        .trim()
    val needle = foldQuery(query)
    val lost = foldText(snippet).contains(needle) && !foldText(clean).contains(needle)
    return if (lost || clean.isEmpty()) snippet else clean
}
