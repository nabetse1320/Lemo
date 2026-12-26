package app.lemo.android.notify

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ReplyPreviewTest {
    private val fence = "\u0060\u0060\u0060"

    @Test
    fun removesMarkdown() {
        val reply = "## Resumen\n\n- **Listo**: envié el *informe* a `ana` ([ver](https://x.test/a_b))\n> Sin errores"
        assertEquals("Resumen • Listo: envié el informe a ana (ver) Sin errores", replyPreview(reply))
    }

    @Test
    fun removesWidgets_closedOrCut() {
        val widget = "${fence}lemo-widget\n{\"type\":\"table\"}\n$fence"
        assertEquals("Antes Después", replyPreview("Antes\n$widget\nDespués"))
        assertEquals("Antes", replyPreview("Antes\n${fence}lemo-widget\n{\"type\":"))
        assertEquals("", replyPreview(widget))
    }

    @Test
    fun keepsCodeAndTableText_withoutTheirMarks() {
        assertEquals("npm run dev", replyPreview("${fence}bash\nnpm run dev\n$fence"))
        assertEquals("Día Total lun 3", replyPreview("| Día | Total |\n|---|:---:|\n| lun | 3 |"))
    }

    @Test
    fun keepsUnderscoresAndAsterisksThatAreNotFormat() {
        assertEquals("mi_archivo_final.txt y 3 * 4", replyPreview("mi_archivo_final.txt y 3 * 4"))
    }

    @Test
    fun cutsLongReplies_withoutBreakingAnEmoji() {
        val long = replyPreview("palabra ".repeat(100))
        assertTrue(long.length <= 241 && long.endsWith("…"))
        assertEquals("ab…", replyPreview("ab\uD83D\uDE00cd", max = 3))
    }
}
