package app.lemo.android.ui

// Analizador de Markdown de las respuestas. Puro (sin Android ni Compose): se prueba en la JVM.
// Es tolerante a propósito: el texto llega a trozos y lo que no se entiende se queda tal cual.

sealed interface MdInline {
    data class Text(val text: String) : MdInline
    data class Bold(val children: List<MdInline>) : MdInline
    data class Italic(val children: List<MdInline>) : MdInline
    data class Strike(val children: List<MdInline>) : MdInline
    data class Code(val text: String) : MdInline

    /** `image`: era ![…](…); no se descarga, se ofrece como enlace. */
    data class Link(val url: String, val children: List<MdInline>, val image: Boolean = false) : MdInline
}

enum class MdAlign { START, CENTER, END }

/** `checked` null = viñeta normal; si no, casilla. */
data class MdItem(val blocks: List<MdBlock>, val checked: Boolean? = null)

sealed interface MdBlock {
    data class Paragraph(val content: List<MdInline>) : MdBlock
    data class Heading(val level: Int, val content: List<MdInline>) : MdBlock
    data class Items(val ordered: Boolean, val start: Int, val items: List<MdItem>) : MdBlock
    data class Quote(val blocks: List<MdBlock>) : MdBlock
    data class CodeBlock(val language: String, val code: String) : MdBlock
    data class Table(
        val align: List<MdAlign>,
        val header: List<List<MdInline>>,
        val rows: List<List<List<MdInline>>>,
    ) : MdBlock

    data object Rule : MdBlock
}

/** Citas y listas anidadas más hondo se quedan como texto (y no desbordan la pila). */
private const val MAX_DEPTH = 6
private const val MAX_LINK_TEXT = 500
private const val MAX_URL = 2_000
private const val MAX_OPEN_MARKS = 32
/** Tiras de marcas más largas son texto: como formato anidarían miles de niveles. */
private const val MAX_MARK_RUN = 3
private const val MAX_COLUMNS = 30

fun parseMarkdown(text: String): List<MdBlock> = parseDocument(text).blocks

/**
 * Para el texto que llega a trozos: los bloques que ya no pueden cambiar se conservan (los mismos
 * objetos, así Compose no los repinta) y solo se analiza el final.
 */
class MarkdownCache {
    private var doneText = ""
    private var done: List<MdBlock> = emptyList()

    fun parse(text: String): List<MdBlock> {
        if (!text.startsWith(doneText)) {
            doneText = ""
            done = emptyList()
        }
        val tail = parseDocument(text.substring(doneText.length))
        val all = done + tail.blocks
        if (tail.stableBlocks > 0) {
            done = all.subList(0, done.size + tail.stableBlocks).toList()
            doneText = text.substring(0, doneText.length + tail.stableLength)
        }
        return all
    }
}

private class Document(val blocks: List<MdBlock>, val stableBlocks: Int, val stableLength: Int)

private fun parseDocument(text: String): Document {
    val lines = ArrayList<String>()
    val starts = ArrayList<Int>()
    var at = 0
    while (true) {
        val end = text.indexOf('\n', at)
        starts.add(at)
        lines.add(text.substring(at, if (end < 0) text.length else end).removeSuffix("\r"))
        if (end < 0) break
        at = end + 1
    }
    val found = parseBlocks(lines, 0)
    // Un bloque queda cerrado cuando después, tras una línea en blanco, ya empezó otro cuya primera
    // línea está completa: nada de lo que se añada puede cambiar lo anterior.
    val cut = found.indices.reversed().firstOrNull { k ->
        val line = found[k].first
        k > 0 && line > 0 && line < lines.lastIndex && lines[line - 1].isBlank()
    }
    return Document(found.map { it.second }, cut ?: 0, cut?.let { starts[found[it].first] } ?: 0)
}

// ---------- Bloques ----------

private fun indentOf(line: String): Int {
    var i = 0
    while (i < line.length && (line[i] == ' ' || line[i] == '\t')) i++
    return i
}

private class Fence(val indent: Int, val mark: Char, val length: Int, val info: String)

private fun fenceOf(line: String): Fence? {
    val indent = indentOf(line)
    val mark = line.getOrNull(indent) ?: return null
    if (mark != '`' && mark != '~') return null
    var end = indent
    while (end < line.length && line[end] == mark) end++
    if (end - indent < 3) return null
    val info = line.substring(end).trim()
    // «```x```» en una línea es código en línea, no un bloque.
    if (mark == '`' && '`' in info) return null
    return Fence(indent, mark, end - indent, info)
}

private fun closesFence(line: String, fence: Fence): Boolean {
    val t = line.trim()
    return t.length >= fence.length && t.all { it == fence.mark }
}

private fun headingOf(line: String): Pair<Int, String>? {
    val indent = indentOf(line)
    if (indent > 3) return null
    var end = indent
    while (end < line.length && line[end] == '#') end++
    val level = end - indent
    if (level !in 1..6 || (end < line.length && line[end] != ' ' && line[end] != '\t')) return null
    var title = line.substring(end).trim()
    val closing = title.trimEnd('#')
    if (closing.isEmpty() || closing.endsWith(' ')) title = closing.trimEnd()
    // Una almohadilla suelta (quizá a medio llegar) sigue siendo texto.
    return if (title.isEmpty()) null else level to title
}

private fun isRule(line: String): Boolean {
    if (indentOf(line) > 3) return false
    var mark = ' '
    var count = 0
    for (c in line) {
        if (c == ' ' || c == '\t') continue
        if (c != '-' && c != '*' && c != '_') return false
        if (mark != ' ' && c != mark) return false
        mark = c
        count++
    }
    return count >= 3
}

private fun isQuote(line: String): Boolean = indentOf(line).let { it <= 3 && line.getOrNull(it) == '>' }

private class Marker(val indent: Int, val ordered: Boolean, val number: Int, val column: Int, val content: String)

private fun markerOf(line: String): Marker? {
    val indent = indentOf(line)
    val first = line.getOrNull(indent) ?: return null
    var end = indent
    var number = 0
    val ordered = first in '0'..'9'
    if (ordered) {
        while (end < line.length && line[end] in '0'..'9' && end - indent < 9) end++
        if (line.getOrNull(end) != '.' && line.getOrNull(end) != ')') return null
        number = line.substring(indent, end).toInt()
        end++
    } else {
        if (first != '-' && first != '*' && first != '+' && first != '•') return null
        end++
    }
    if (end < line.length && line[end] != ' ' && line[end] != '\t') return null
    var content = end
    while (content < line.length && (line[content] == ' ' || line[content] == '\t')) content++
    val column = if (content - end > 4 || content >= line.length) end + 1 else content
    return Marker(indent, ordered, number, column, line.substring(minOf(column, line.length)))
}

/** Celdas de una fila de tabla: «|» sin escapar y fuera de código en línea. */
private fun cells(line: String): List<String> {
    var row = line.trim()
    if (row.startsWith("|")) row = row.substring(1)
    if (row.endsWith("|") && !row.endsWith("\\|")) row = row.dropLast(1)
    val out = ArrayList<String>()
    val cell = StringBuilder()
    var code = false
    var i = 0
    while (i < row.length) {
        val c = row[i]
        if (c == '\\' && row.getOrNull(i + 1) == '|') {
            cell.append('|')
            i += 2
            continue
        }
        if (c == '`') code = !code
        if (c == '|' && !code) {
            out.add(cell.toString().trim())
            cell.setLength(0)
        } else {
            cell.append(c)
        }
        i++
    }
    out.add(cell.toString().trim())
    return out
}

/** La línea «|---|:--:|»: alineación de cada columna, o null si no lo es. */
private fun delimiterRow(line: String): List<MdAlign>? {
    if ('|' !in line || line.any { it != '|' && it != '-' && it != ':' && it != ' ' && it != '\t' }) return null
    return cells(line).map { cell ->
        val left = cell.startsWith(':')
        val right = cell.length > 1 && cell.endsWith(':')
        val dashes = cell.removePrefix(":").removeSuffix(":")
        if (dashes.isEmpty() || dashes.any { it != '-' }) return null
        when {
            left && right -> MdAlign.CENTER
            right -> MdAlign.END
            else -> MdAlign.START
        }
    }
}

private fun startsTable(lines: List<String>, i: Int): Boolean {
    if ('|' !in lines[i] || i + 1 >= lines.size) return false
    val align = delimiterRow(lines[i + 1]) ?: return false
    return align.size <= MAX_COLUMNS && cells(lines[i]).size == align.size
}

/** ¿La línea `i` corta el párrafo que venía? */
private fun interrupts(lines: List<String>, i: Int): Boolean {
    val line = lines[i]
    if (fenceOf(line) != null || headingOf(line) != null || isRule(line) || isQuote(line) || startsTable(lines, i)) return true
    val marker = markerOf(line) ?: return false
    // «…nació en\n1994. Fue…» no es una lista: en mitad de un párrafo solo empieza en 1 o tras «:».
    return marker.content.isNotBlank() && (!marker.ordered || marker.number == 1 || lines[i - 1].trimEnd().endsWith(':'))
}

/** Los bloques con la línea en la que empieza cada uno. */
private fun parseBlocks(lines: List<String>, depth: Int): List<Pair<Int, MdBlock>> {
    val out = ArrayList<Pair<Int, MdBlock>>()
    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        if (line.isBlank()) {
            i++
            continue
        }
        if (depth >= MAX_DEPTH) {
            val rest = lines.subList(i, lines.size).joinToString("\n").trim()
            out.add(i to MdBlock.Paragraph(listOf(MdInline.Text(rest))))
            break
        }
        val start = i
        val fence = fenceOf(line)
        val heading = headingOf(line)
        when {
            fence != null -> {
                val code = ArrayList<String>()
                i++
                while (i < lines.size && !closesFence(lines[i], fence)) {
                    code.add(lines[i].drop(minOf(fence.indent, indentOf(lines[i]))))
                    i++
                }
                i++
                out.add(start to MdBlock.CodeBlock(fence.info.substringBefore(' '), code.joinToString("\n").trimEnd('\n')))
            }
            heading != null -> {
                out.add(start to MdBlock.Heading(heading.first, parseInline(heading.second)))
                i++
            }
            isRule(line) -> {
                out.add(start to MdBlock.Rule)
                i++
            }
            isQuote(line) -> {
                val inner = ArrayList<String>()
                while (i < lines.size) {
                    val l = lines[i]
                    if (isQuote(l)) {
                        inner.add(l.substring(indentOf(l) + 1).removePrefix(" "))
                    } else if (l.isNotBlank() && inner.last().isNotBlank() && !interrupts(lines, i)) {
                        inner.add(l)
                    } else {
                        break
                    }
                    i++
                }
                out.add(start to MdBlock.Quote(parseBlocks(inner, depth + 1).map { it.second }))
            }
            startsTable(lines, i) -> {
                val align = delimiterRow(lines[i + 1])!!.toMutableList()
                val rows = arrayListOf(cells(line))
                i += 2
                while (i < lines.size && lines[i].isNotBlank() && '|' in lines[i] &&
                    fenceOf(lines[i]) == null && headingOf(lines[i]) == null && !isQuote(lines[i])
                ) {
                    val row = cells(lines[i])
                    // Lo que pase del máximo de columnas va junto en la última.
                    rows.add(
                        if (row.size <= MAX_COLUMNS) row
                        else row.take(MAX_COLUMNS - 1) + row.drop(MAX_COLUMNS - 1).joinToString(" | "),
                    )
                    i++
                }
                // Una fila con celdas de más ensancha la tabla: no se pierde texto.
                val columns = rows.maxOf { it.size }
                while (align.size < columns) align.add(MdAlign.START)
                val parsed = rows.map { row -> List(columns) { parseInline(row.getOrElse(it) { "" }) } }
                out.add(start to MdBlock.Table(align, parsed.first(), parsed.drop(1)))
            }
            markerOf(line) != null -> i = parseList(lines, i, depth, out)
            else -> {
                val body = arrayListOf(line)
                i++
                while (i < lines.size && lines[i].isNotBlank() && !interrupts(lines, i)) {
                    body.add(lines[i])
                    i++
                }
                out.add(start to MdBlock.Paragraph(parseInline(body.joinToString("\n") { it.trimEnd() }.trim())))
            }
        }
    }
    return out
}

/** Lee la lista que empieza en `from`; devuelve la línea siguiente. */
private fun parseList(lines: List<String>, from: Int, depth: Int, out: MutableList<Pair<Int, MdBlock>>): Int {
    val first = markerOf(lines[from])!!
    val items = ArrayList<MdItem>()
    var i = from
    while (true) {
        val marker = markerOf(lines[i])!!
        val nested = marker.indent + 2
        val body = arrayListOf(marker.content)
        i++
        while (i < lines.size) {
            val line = lines[i]
            if (line.isBlank()) {
                var next = i + 1
                while (next < lines.size && lines[next].isBlank()) next++
                val indent = if (next < lines.size) indentOf(lines[next]) else -1
                // Tras una línea en blanco solo sigue en el elemento lo que venga sangrado.
                if (indent >= marker.column || (indent >= nested && markerOf(lines[next]) != null)) {
                    while (i < next) {
                        body.add("")
                        i++
                    }
                    continue
                }
                break
            }
            val indent = indentOf(line)
            val inner = markerOf(line)
            if (inner != null && indent < nested) break
            if (indent >= marker.column) {
                body.add(line.substring(marker.column))
            } else if (inner != null) {
                body.add(line.substring(indent))
            } else if (indent > 0 && !interrupts(lines, i)) {
                body.add(line.substring(indent))
            } else {
                break
            }
            i++
        }
        var checked: Boolean? = null
        val box = body[0]
        if (box.length >= 3 && box[0] == '[' && box[2] == ']' && box[1] in " xX" && (box.length == 3 || box[3] == ' ')) {
            checked = box[1] != ' '
            body[0] = box.substring(minOf(4, box.length))
        }
        items.add(MdItem(parseBlocks(body, depth + 1).map { it.second }, checked))
        var next = i
        while (next < lines.size && lines[next].isBlank()) next++
        val sibling = if (next < lines.size && !isRule(lines[next])) markerOf(lines[next]) else null
        if (sibling == null || sibling.ordered != first.ordered || sibling.indent >= nested) break
        i = next
    }
    out.add(from to MdBlock.Items(first.ordered, if (first.ordered) first.number else 1, items))
    return i
}

// ---------- En línea ----------

private const val ESCAPABLE = "*_`~[]#|<>"

/** Caracteres invisibles que cambian el orden del texto: en una dirección solo sirven para engañar. */
private fun isHidden(c: Char): Boolean =
    c.isISOControl() || c in '\u200B'..'\u200F' || c in '\u202A'..'\u202E' || c in '\u2066'..'\u2069' || c == '\uFEFF'

/** Solo http, https y mailto; lo demás se queda como texto. */
fun isAllowedLink(url: String): Boolean {
    if (url.length > MAX_URL || url.any { it.isWhitespace() || isHidden(it) }) return false
    return listOf("http://", "https://", "mailto:").any { url.length > it.length && url.startsWith(it, ignoreCase = true) }
}

/** Texto visible de unos trozos. */
fun plainText(inlines: List<MdInline>): String = buildString {
    for (node in inlines) {
        when (node) {
            is MdInline.Text -> append(node.text)
            is MdInline.Code -> append(node.text)
            is MdInline.Bold -> append(plainText(node.children))
            is MdInline.Italic -> append(plainText(node.children))
            is MdInline.Strike -> append(plainText(node.children))
            is MdInline.Link -> append(plainText(node.children))
        }
    }
}

/** Una marca (*, _ o ~) abierta, a la espera de su cierre. `position`: su texto dentro de la lista. */
private class OpenMark(val mark: Char, var count: Int, val position: Int)

private fun isPunctuation(c: Char): Boolean = !c.isLetterOrDigit() && !c.isWhitespace()

fun parseInline(text: String, inLink: Boolean = false): List<MdInline> {
    val parts = ArrayList<MdInline>()
    val open = ArrayList<OpenMark>()
    val literal = StringBuilder()
    fun flush() {
        if (literal.isNotEmpty()) {
            parts.add(MdInline.Text(literal.toString()))
            literal.setLength(0)
        }
    }
    // Dónde empieza cada tira de acentos graves, por longitud: buscar el cierre no recorre el resto.
    val ticks = HashMap<Int, ArrayList<Int>>()
    var t = text.indexOf('`')
    while (t >= 0) {
        var end = t
        while (end < text.length && text[end] == '`') end++
        ticks.getOrPut(end - t) { ArrayList() }.add(t)
        t = text.indexOf('`', end)
    }

    var i = 0
    while (i < text.length) {
        val c = text[i]
        when {
            c == '\\' && i + 1 < text.length && text[i + 1] in ESCAPABLE && (i == 0 || text[i - 1] != '\\') &&
                !isWindowsPath(text, i) -> {
                literal.append(text[i + 1])
                i += 2
            }
            c == '`' -> {
                var end = i
                while (end < text.length && text[end] == '`') end++
                val length = end - i
                val runs = ticks[length]
                val found = runs?.binarySearch(end)?.let { if (it >= 0) it else -it - 1 }
                val close = if (runs != null && found != null && found < runs.size) runs[found] else -1
                if (close < 0) {
                    literal.append(text, i, end)
                    i = end
                } else {
                    var code = text.substring(end, close).replace('\n', ' ')
                    if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ')) code = code.substring(1, code.length - 1)
                    flush()
                    parts.add(MdInline.Code(code))
                    i = close + length
                }
            }
            !inLink && (c == '[' || (c == '!' && text.getOrNull(i + 1) == '[')) -> {
                val image = c == '!'
                val link = linkAt(text, if (image) i + 1 else i)
                if (link == null) {
                    literal.append(c)
                    i++
                } else {
                    val (label, url, next) = link
                    flush()
                    val children = if (label.isBlank()) listOf(MdInline.Text(url)) else parseInline(label, inLink = true)
                    parts.add(MdInline.Link(url, children, image))
                    i = next
                }
            }
            !inLink && c == '<' -> {
                val close = text.indexOf('>', i + 1).takeIf { it in 0..(i + MAX_URL) }
                val url = close?.let { text.substring(i + 1, it) }
                if (close != null && url != null && isAllowedLink(url)) {
                    flush()
                    parts.add(MdInline.Link(url, listOf(MdInline.Text(url))))
                    i = close + 1
                } else {
                    literal.append(c)
                    i++
                }
            }
            !inLink && (c == 'h' || c == 'H' || c == 'm' || c == 'M') && startsBareUrl(text, i) -> {
                val url = bareUrlAt(text, i)
                if (isAllowedLink(url)) {
                    flush()
                    parts.add(MdInline.Link(url, listOf(MdInline.Text(url))))
                } else {
                    literal.append(url)
                }
                i += url.length
            }
            c == '*' || c == '_' || c == '~' -> {
                var end = i
                while (end < text.length && text[end] == c) end++
                var count = end - i
                if (count > MAX_MARK_RUN) {
                    literal.append(text, i, end)
                    i = end
                    continue
                }
                val before = if (i > 0) text[i - 1] else ' '
                val after = if (end < text.length) text[end] else ' '
                val left = !after.isWhitespace() && (!isPunctuation(after) || before.isWhitespace() || isPunctuation(before))
                val right = !before.isWhitespace() && (!isPunctuation(before) || after.isWhitespace() || isPunctuation(after))
                var canOpen = left
                var canClose = right
                if (c == '_') {
                    // «snake_case» no es cursiva.
                    canOpen = left && (!right || isPunctuation(before))
                    canClose = right && (!left || isPunctuation(after))
                } else if (c == '*' && count == 1 && before.isLetterOrDigit() && after.isLetterOrDigit()) {
                    // «2*3*4» tampoco.
                    canOpen = false
                    canClose = false
                } else if (c == '~' && count != 2) {
                    canOpen = false
                    canClose = false
                }
                flush()
                while (canClose && count > 0) {
                    val at = open.indexOfLast { it.mark == c }
                    if (at < 0) break
                    val opener = open[at]
                    val inside = parts.subList(opener.position + 1, parts.size)
                    if (inside.isEmpty()) break
                    val used = if (count >= 2 && opener.count >= 2) 2 else 1
                    val children = mergeText(inside)
                    inside.clear()
                    // Lo abierto dentro y sin cerrar se queda como texto.
                    while (open.size > at + 1) open.removeAt(open.lastIndex)
                    opener.count -= used
                    count -= used
                    if (opener.count == 0) {
                        parts.removeAt(opener.position)
                        open.removeAt(at)
                    } else {
                        parts[opener.position] = MdInline.Text(c.toString().repeat(opener.count))
                    }
                    parts.add(
                        when {
                            c == '~' -> MdInline.Strike(children)
                            used == 2 -> MdInline.Bold(children)
                            else -> MdInline.Italic(children)
                        },
                    )
                }
                if (count > 0) {
                    parts.add(MdInline.Text(c.toString().repeat(count)))
                    if (canOpen) {
                        open.add(OpenMark(c, count, parts.lastIndex))
                        if (open.size > MAX_OPEN_MARKS) open.removeAt(0)
                    }
                }
                i = end
            }
            else -> {
                literal.append(c)
                i++
            }
        }
    }
    flush()
    return mergeText(parts)
}

/** En «C:\carpeta\*.log» la barra es parte de la ruta, no un escape. */
private fun isWindowsPath(text: String, at: Int): Boolean {
    var i = at - 1
    val limit = maxOf(0, at - 260)
    while (i >= limit && !text[i].isWhitespace() && text[i] != '`') {
        if (text[i] == '\\' && (text.getOrNull(i - 1) == ':' || text.getOrNull(i - 1) == '\\')) return true
        i--
    }
    return false
}

/** Junta los textos seguidos. */
private fun mergeText(parts: List<MdInline>): List<MdInline> {
    val out = ArrayList<MdInline>(parts.size)
    val run = StringBuilder()
    for (node in parts) {
        if (node is MdInline.Text) {
            run.append(node.text)
            continue
        }
        if (run.isNotEmpty()) out.add(MdInline.Text(run.toString()))
        run.setLength(0)
        out.add(node)
    }
    if (run.isNotEmpty()) out.add(MdInline.Text(run.toString()))
    return out
}

/** «[texto](dirección "título")» desde el corchete: texto, dirección y posición siguiente. */
private fun linkAt(text: String, from: Int): Triple<String, String, Int>? {
    var depth = 0
    var i = from
    val limit = minOf(text.length, from + MAX_LINK_TEXT)
    while (i < limit) {
        if (text[i] == '[') depth++
        if (text[i] == ']' && --depth == 0) break
        i++
    }
    if (i >= limit || text.getOrNull(i + 1) != '(') return null
    val label = text.substring(from + 1, i)
    var parens = 0
    var j = i + 1
    val end = minOf(text.length, j + MAX_URL)
    while (j < end && text[j] != '\n') {
        if (text[j] == '(') parens++
        if (text[j] == ')' && --parens == 0) break
        j++
    }
    if (j >= end || text[j] != ')') return null
    val target = text.substring(i + 2, j).trim()
    val url = target.substringBefore(' ').removeSurrounding("<", ">")
    // Tras la dirección solo cabe un «"título"»: si no, no es un enlace y no se pierde nada.
    val title = target.substringAfter(' ', "").trim()
    if (title.isNotEmpty() && title[0] != '"' && title[0] != '\'') return null
    return if (isAllowedLink(url)) Triple(label, url, j + 1) else null
}

private fun startsBareUrl(text: String, i: Int): Boolean =
    (i == 0 || !text[i - 1].isLetterOrDigit()) &&
        (text.startsWith("http://", i, ignoreCase = true) || text.startsWith("https://", i, ignoreCase = true) ||
            text.startsWith("mailto:", i, ignoreCase = true))

private fun bareUrlAt(text: String, from: Int): String {
    var end = from
    while (end < text.length && !text[end].isWhitespace() && text[end] !in "<>\"`|" && !isHidden(text[end])) end++
    var round = 0
    var square = 0
    for (k in from until end) {
        when (text[k]) {
            '(' -> round++
            ')' -> round--
            '[' -> square++
            ']' -> square--
        }
    }
    // La puntuación final es de la frase, salvo un paréntesis que se abrió dentro de la dirección.
    while (end > from) {
        val last = text[end - 1]
        if (last in ".,;:!?'*_~»”’}…") {
            end--
        } else if (last == ')' && round < 0) {
            end--
            round++
        } else if (last == ']' && square < 0) {
            end--
            square++
        } else {
            break
        }
    }
    return text.substring(from, end)
}
