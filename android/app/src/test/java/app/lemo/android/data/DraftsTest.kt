package app.lemo.android.data

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DraftsTest {

    @Test
    fun keepsOnePerConversation_andOneForTheNewOne() {
        val drafts = Drafts()
        drafts.put(null, "nueva")
        drafts.put("a", "para a")
        assertEquals("nueva", drafts.get(null))
        assertEquals("para a", drafts.get("a"))
        assertEquals("", drafts.get("b"))
    }

    @Test
    fun emptyingTheBox_removesIt() {
        val drafts = Drafts()
        drafts.put("a", "algo")
        assertTrue(drafts.put("a", "  "))
        assertEquals("", drafts.get("a"))
        assertNull(drafts.encode())
    }

    @Test
    fun survivesRestart_keepingTextAsWritten() {
        val drafts = Drafts()
        drafts.put(null, "una línea\ny otra ")
        drafts.put("a", "«comillas» \"dobles\"")
        val restored = Drafts(drafts.encode())
        assertEquals("una línea\ny otra ", restored.get(null))
        assertEquals("«comillas» \"dobles\"", restored.get("a"))
        assertEquals("", Drafts("no es json").get(null))
    }

    @Test
    fun removeIfSent_keepsWhatWasWrittenAfterwards() {
        val drafts = Drafts()
        drafts.put("a", "hola ")
        assertTrue(drafts.removeIfSent("a", "hola"))
        drafts.put("a", "otra cosa")
        assertFalse(drafts.removeIfSent("a", "hola"))
        assertEquals("otra cosa", drafts.get("a"))
    }

    @Test
    fun capacity_dropsTheLeastRecentlyEdited() {
        val drafts = Drafts(capacity = 2)
        drafts.put("a", "1")
        drafts.put("b", "2")
        drafts.put("a", "1 bis")
        drafts.put("c", "3")
        assertEquals("", drafts.get("b"))
        assertEquals("1 bis", drafts.get("a"))
        // El orden también se conserva tras reiniciar.
        val restored = Drafts(drafts.encode(), capacity = 2)
        restored.put("d", "4")
        assertEquals("", restored.get("a"))
    }

    @Test
    fun store_writesOnFlushAndOnClear() {
        var disk: String? = null
        var writes = 0
        val store = DraftStore(CoroutineScope(Dispatchers.Unconfined), { disk }, { disk = it; writes++ }, Dispatchers.Unconfined)
        store.set("a", "h")
        store.set("a", "ho")
        // Con la pausa aún en marcha no se ha escrito nada.
        assertEquals(0, writes)
        store.flush()
        assertEquals("ho", Drafts(disk).get("a"))
        assertEquals(1, writes)
        store.flush()
        assertEquals(1, writes)
        store.clear()
        assertNull(disk)
    }
}
