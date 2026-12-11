package app.lemo.android.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle

// Mismo formateador mínimo que src/renderer/markdown.ts: negrita, código, cursiva y enlaces
// (solo su texto, no son clicables).
private val INLINE = Regex("`[^`\\n]+`|\\*\\*[^*\\n]+\\*\\*|\\*[^*\\n]+\\*")
private val LINK = Regex("\\[([^\\]\\n]+)]\\(([^)\\s]+)\\)")

/** Convierte el texto de Lemo en texto con formato (sin HTML). */
fun markdownToAnnotated(text: String, codeBackground: Color): AnnotatedString {
    val source = text.replace(LINK, "$1")
    return buildAnnotatedString {
        var last = 0
        for (match in INLINE.findAll(source)) {
            if (match.range.first > last) append(source.substring(last, match.range.first))
            val token = match.value
            when {
                token.startsWith("`") -> withStyle(
                    SpanStyle(fontFamily = FontFamily.Monospace, background = codeBackground),
                ) { append(token.substring(1, token.length - 1)) }
                token.startsWith("**") -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) {
                    append(token.substring(2, token.length - 2))
                }
                else -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) {
                    append(token.substring(1, token.length - 1))
                }
            }
            last = match.range.last + 1
        }
        if (last < source.length) append(source.substring(last))
    }
}
