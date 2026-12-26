package app.lemo.android.share

// Lo que llega por «Compartir». Cualquier app puede mandarlo: nada de esto es de fiar. Puro, sin Android.

/** Como el tope de un mensaje en el portátil (MAX_TEXT_CHARS de src/host/brain/brain.ts). */
const val MAX_SHARED_TEXT = 20_000
private const val MAX_NAME = 120

/** Lo aceptado de un «Compartir». `rejected`: archivos que no se aceptaron. */
data class SharedContent(val text: String, val uris: List<String>, val rejected: Int = 0) {
    val isEmpty: Boolean get() = text.isEmpty() && uris.isEmpty()
}

/**
 * Solo archivos que otra app entrega por un proveedor. Nunca `file://` (podría apuntar a los datos de
 * Lemo) ni proveedores propios: nadie debe poder hacernos subir archivos privados de la app.
 */
fun isAcceptedUri(scheme: String?, authority: String?, packageName: String): Boolean {
    if (scheme != "content" || authority.isNullOrEmpty()) return false
    // «10@autoridad» es la misma autoridad en otro usuario del teléfono.
    val owner = authority.substringAfterLast('@')
    return owner != packageName && !owner.startsWith("$packageName.")
}

/** Asunto y texto, sin repetirlos cuando uno ya contiene al otro, y con tope de longitud. */
fun sharedText(subject: String?, texts: List<String>): String {
    val body = texts.map { clean(it) }.filter { it.isNotEmpty() }.distinct().joinToString("\n\n")
    val title = clean(subject.orEmpty())
    val joined = when {
        title.isEmpty() || body.contains(title, ignoreCase = true) -> body
        body.isEmpty() -> title
        else -> "$title\n\n$body"
    }
    return cut(joined, MAX_SHARED_TEXT)
}

/** Detrás del borrador que hubiera, sin perderlo: lo que se recorta es lo nuevo. */
fun appendShared(draft: String, shared: String): String = when {
    shared.isEmpty() -> draft
    draft.isBlank() -> shared
    else -> {
        val room = MAX_SHARED_TEXT - draft.length - 2
        if (room <= 0) draft else draft.trimEnd() + "\n\n" + cut(shared, room)
    }
}

/** Sin rutas, sin caracteres de control ni de dirección del texto y sin pasarse de largo; "" si no queda nada. */
fun safeAttachmentName(raw: String): String {
    val name = raw.substringAfterLast('/').substringAfterLast('\\')
        .filterNot { it.isISOControl() || isDirectionMark(it) }
        .trim()
    if (name.all { it == '.' }) return ""
    if (name.length <= MAX_NAME) return name
    val extension = name.substring(name.lastIndexOf('.').takeIf { it > 0 && name.length - it <= 16 } ?: name.length)
    return cut(name, MAX_NAME - extension.length) + extension
}

internal fun isDirectionMark(c: Char): Boolean = c in '\u200B'..'\u200F' || c in '\u202A'..'\u202E' || c in '\u2066'..'\u2069'

private fun clean(text: String): String = cut(text, MAX_SHARED_TEXT + 1).replace("\r\n", "\n").replace("\u0000", "").trim()

/** take() sin partir un emoji. */
private fun cut(text: String, max: Int): String {
    if (text.length <= max) return text
    val end = if (max > 0 && text[max - 1].isHighSurrogate()) max - 1 else max
    return text.substring(0, end)
}
