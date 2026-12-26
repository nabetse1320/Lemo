package app.lemo.android.ui

import app.lemo.android.protocol.SavedMemory
import org.junit.Assert.assertEquals
import org.junit.Test

class MemoriesCardTest {
    @Test
    fun showsTheProjectBeforeTheText() {
        assertEquals("Zumbi: Usa Laravel", memoryLine("[Zumbi] Usa Laravel"))
        assertEquals("Le gusta el té [verde]", memoryLine("Le gusta el té [verde]"))
    }

    @Test
    fun reloadKeepsWhatCanStillBeUndone() {
        fun user(key: Long) = ChatItem.User(key, "u$key")
        val card = ChatItem.Memories(9, listOf(SavedMemory("m", "x")))
        val done = card.copy(key = 10, undo = UndoState.DONE)
        // La recarga trae claves nuevas y mensajes de otro equipo.
        assertEquals(listOf(11L, 9L, 12L), keepMemories(listOf(user(1), card, done, user(2)), listOf(user(11), user(12))).map { it.key })
        assertEquals(listOf(11L, 12L, 9L), keepMemories(listOf(user(1), card), listOf(user(11), user(12))).map { it.key })
        assertEquals(listOf(9L, 11L), keepMemories(listOf(card, user(1), user(2)), listOf(user(11))).map { it.key })
    }

    @Test
    fun titles() {
        assertEquals("Guardé un recuerdo", memoriesTitle(1, UndoState.READY))
        assertEquals("Guardé 3 recuerdos", memoriesTitle(3, UndoState.WORKING))
        assertEquals("Recuerdo olvidado", memoriesTitle(1, UndoState.DONE))
        assertEquals("Recuerdos olvidados", memoriesTitle(3, UndoState.DONE))
    }
}
