package app.lemo.android.notify

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SeenIdsTest {

    @Test
    fun addReportsNewIdsOnly() {
        val seen = SeenIds()
        assertTrue(seen.add("n1"))
        assertFalse(seen.add("n1"))
        assertTrue("n1" in seen)
        assertFalse("n2" in seen)
    }

    @Test
    fun emptyIdIsNeverNew() {
        assertFalse(SeenIds().add(""))
    }

    @Test
    fun evictsOldestWhenFull() {
        val seen = SeenIds(capacity = 2)
        seen.add("a")
        seen.add("b")
        seen.add("c")
        assertFalse("a" in seen)
        assertTrue("b" in seen)
        assertTrue("c" in seen)
        // "a" ya no está: si vuelve, cuenta como nuevo.
        assertTrue(seen.add("a"))
    }

    @Test
    fun storageRoundTripKeepsOrderAndCapacity() {
        val seen = SeenIds(capacity = 3)
        listOf("x", "y", "z", "w").forEach { seen.add(it) }
        val restored = SeenIds.fromStorage(seen.toStorage(), capacity = 3)
        assertEquals("y\nz\nw", restored.toStorage())
        assertFalse("x" in restored)
    }

    @Test
    fun fromStorageToleratesNullAndBlankLines() {
        assertEquals("", SeenIds.fromStorage(null).toStorage())
        assertEquals("a\nb", SeenIds.fromStorage("a\n\nb\n").toStorage())
    }

    @Test
    fun recentMeansWithinMaxAge() {
        val now = 1_000_000_000L
        assertTrue(isRecent(now - 1_000L, now))
        assertTrue(isRecent(now - MAX_NOTICE_AGE_MS, now))
        assertFalse(isRecent(now - MAX_NOTICE_AGE_MS - 1, now))
        // Sin hora del host no se considera reciente.
        assertFalse(isRecent(0L, now))
    }
}
