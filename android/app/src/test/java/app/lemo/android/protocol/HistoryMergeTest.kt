package app.lemo.android.protocol

import org.junit.Assert.assertEquals
import org.junit.Test

class HistoryMergeTest {

    private fun file(id: String, at: Long) = SessionFileEntry(SharedFile(id = id, name = "$id.txt", path = "/tmp/$id"), at)

    private fun shape(entries: List<HistoryEntry>) = entries.map { e -> e.role to e.files.map { it.id } }

    private val turns = listOf(
        SessionTurn("user", "a", 10),
        SessionTurn("assistant", "A", 20),
        SessionTurn("user", "b", 30),
        SessionTurn("assistant", "B", 40),
    )

    @Test
    fun hangsEachFileFromTheReplyThatFollowsIt() {
        val merged = mergeHistory(turns, listOf(file("2", 35), file("1", 15), file("1", 15), file("3", 40)))
        assertEquals(
            listOf("user" to emptyList(), "assistant" to listOf("1"), "user" to emptyList(), "assistant" to listOf("2", "3")),
            shape(merged),
        )
        assertEquals("A", merged[1].text)
    }

    @Test
    fun aFileWithoutItsReplyGetsItsOwnBubbleInPlace() {
        // La petición «a» falló tras compartir; y lo último aún no tiene respuesta.
        val merged = mergeHistory(
            listOf(SessionTurn("user", "a", 10), SessionTurn("user", "b", 30)),
            listOf(file("1", 15), file("2", 50)),
        )
        assertEquals(
            listOf("user" to emptyList(), "assistant" to listOf("1"), "user" to emptyList(), "assistant" to listOf("2")),
            shape(merged),
        )
        assertEquals(listOf("assistant" to listOf("1")), shape(mergeHistory(emptyList(), listOf(file("1", 1)))))
    }

    @Test
    fun withoutFilesTheHistoryIsTheSame() {
        assertEquals(turns.map { it.text }, mergeHistory(turns, emptyList()).map { it.text })
    }

    @Test
    fun attachmentLinesBecomeAttachments() {
        val (text, files) = splitAttachments(
            "Mira esto\n\n📎 foto (1).jpg (1,5 MB) · en el portátil: ~/Lemo/Recibidos/foto (1).jpg\n📎 nota.txt (12 B)",
        )
        assertEquals("Mira esto", text)
        assertEquals(listOf(SentAttachment("foto (1).jpg", 1_572_864), SentAttachment("nota.txt", 12)), files)
        // Solo archivos, y los del PC.
        assertEquals("" to listOf(SentAttachment("a.pdf", 2048)), splitAttachments("📎 a.pdf (2 KB) · en el PC: C:\\Users\\a.pdf"))
        // Un clip que escribió el usuario, o que no va al final, se queda como texto.
        for (plain in listOf("📎 hola", "📎 a.pdf (2 KB)\nresúmelo", "")) assertEquals(plain to emptyList<SentAttachment>(), splitAttachments(plain))
    }
}
