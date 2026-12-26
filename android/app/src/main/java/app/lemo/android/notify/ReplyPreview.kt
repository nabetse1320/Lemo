package app.lemo.android.notify

import app.lemo.android.ui.spokenReply

/** Caracteres de la respuesta que caben en un aviso desplegado. */
private const val PREVIEW_CHARS = 240

// En Android las llaves y corchetes literales van siempre escapados (motor ICU).
private val OPEN_WIDGET = Regex("\u0060{3}lemo-widget[\\s\\S]*")
private val FENCE_LINE = Regex("(?m)^[ \\t]*\u0060{3}.*$")
private val LINK = Regex("!?\\[([^\\]\\n]*)\\]\\([^)\\n]*\\)")
private val HEADING = Regex("(?m)^[ \\t]*#{1,6}[ \\t]+")
private val QUOTE = Regex("(?m)^[ \\t]*>[ \\t]?")
private val BULLET = Regex("(?m)^[ \\t]*[-*+][ \\t]+")
private val TABLE_RULE = Regex("(?m)^[ \\t]*\\|?[ \\t:|-]*-{3}[ \\t:|-]*$")
private val BOLD = Regex("(\\*\\*|__|~~)(.+?)\\1")
private val ITALIC = Regex("\\*([^*\\n]+)\\*")
private val SPACES = Regex("\\s+")

/** El principio de una respuesta como texto corrido: sin Markdown ni bloques lemo-widget. */
fun replyPreview(reply: String, max: Int = PREVIEW_CHARS): String {
    var text = spokenReply(reply)
    // Un bloque sin cerrar (respuesta cortada) tampoco se enseña.
    text = OPEN_WIDGET.replace(text, "")
    text = FENCE_LINE.replace(text, "")
    text = LINK.replace(text, "$1")
    text = TABLE_RULE.replace(text, "")
    text = HEADING.replace(text, "")
    text = QUOTE.replace(text, "")
    text = BULLET.replace(text, "• ")
    text = BOLD.replace(text, "$2")
    text = ITALIC.replace(text, "$1")
    text = text.replace("\u0060", "").replace('|', ' ')
    text = SPACES.replace(text, " ").trim()
    if (text.length <= max) return text
    var end = max
    // No partir un emoji por la mitad.
    if (Character.isHighSurrogate(text[end - 1])) end--
    return text.substring(0, end).trimEnd() + "…"
}
