package app.lemo.android.share

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SharedContentTest {
    private val app = "app.lemo.android"

    @Test
    fun onlyForeignContentUris() {
        assertTrue(isAcceptedUri("content", "com.android.providers.media.documents", app))
        assertTrue(isAcceptedUri("content", "10@media", app))
        assertTrue(isAcceptedUri("content", "app.lemo.androidx.files", app))
        assertFalse(isAcceptedUri("file", "", app))
        assertFalse(isAcceptedUri(null, "x", app))
        assertFalse(isAcceptedUri("content", null, app))
        assertFalse(isAcceptedUri("android.resource", "x", app))
        assertFalse(isAcceptedUri("content", "app.lemo.android.fileprovider", app))
        assertFalse(isAcceptedUri("content", "0@app.lemo.android.fileprovider", app))
        assertFalse(isAcceptedUri("content", "app.lemo.android", app))
    }

    @Test
    fun subjectAndTextWithoutRepeating() {
        assertEquals("Un título\n\nhttps://x.com", sharedText("Un título", listOf("https://x.com")))
        assertEquals("Mira: Un título", sharedText("un título", listOf("Mira: Un título")))
        assertEquals("Asunto", sharedText("Asunto", emptyList()))
        assertEquals("a\n\nb", sharedText(null, listOf("a", " ", "b", "a")))
        assertEquals(MAX_SHARED_TEXT, sharedText("s", listOf("x".repeat(100_000))).length)
        // No parte un emoji en el tope.
        assertFalse(sharedText(null, listOf("x".repeat(MAX_SHARED_TEXT - 1) + "😀")).last().isHighSurrogate())
    }

    @Test
    fun appendsAfterTheDraftWithoutLosingIt() {
        assertEquals("nuevo", appendShared("  ", "nuevo"))
        assertEquals("borrador\n\nnuevo", appendShared("borrador\n", "nuevo"))
        assertEquals("borrador", appendShared("borrador", ""))
        val full = "d".repeat(MAX_SHARED_TEXT)
        assertEquals(full, appendShared(full, "nuevo"))
        assertEquals(MAX_SHARED_TEXT, appendShared("d".repeat(MAX_SHARED_TEXT - 10), "n".repeat(100)).length)
    }

    @Test
    fun safeNames() {
        assertEquals("passwd", safeAttachmentName("../../etc/passwd"))
        assertEquals("b.txt", safeAttachmentName("a\\b.txt"))
        assertEquals("", safeAttachmentName(".."))
        assertEquals("", safeAttachmentName("a/"))
        assertEquals("fotogpj.exe", safeAttachmentName("foto\u202Egpj\u0000.exe"))
        val long = safeAttachmentName("a".repeat(500) + ".pdf")
        assertEquals(120, long.length)
        assertTrue(long.endsWith(".pdf"))
    }
}
