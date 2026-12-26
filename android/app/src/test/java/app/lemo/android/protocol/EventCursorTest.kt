package app.lemo.android.protocol

import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Test

class EventCursorTest {

    private fun env(seq: Long, epoch: String) = AgentEnvelope(seq = seq, epoch = epoch, event = JsonObject(emptyMap()))

    @Test
    fun firstEnvelope_isFresh_andSetsEpoch() {
        val cursor = EventCursor()
        assertEquals(EventCursor.Verdict.FRESH, cursor.accept(env(1, "e1")))
        assertEquals(1L, cursor.seq)
        assertEquals("e1", cursor.epoch)
    }

    @Test
    fun increasingSeq_isFresh() {
        val cursor = EventCursor()
        cursor.accept(env(1, "e1"))
        assertEquals(EventCursor.Verdict.FRESH, cursor.accept(env(2, "e1")))
        assertEquals(EventCursor.Verdict.FRESH, cursor.accept(env(5, "e1")))
        assertEquals(5L, cursor.seq)
    }

    @Test
    fun repeatedOrOlderSeq_isDuplicate_andDoesNotMoveCursor() {
        val cursor = EventCursor()
        cursor.accept(env(3, "e1"))
        assertEquals(EventCursor.Verdict.DUPLICATE, cursor.accept(env(3, "e1")))
        assertEquals(EventCursor.Verdict.DUPLICATE, cursor.accept(env(2, "e1")))
        assertEquals(3L, cursor.seq)
    }

    @Test
    fun epochChange_meansHostRestarted_andResetsSeq() {
        val cursor = EventCursor()
        cursor.accept(env(40, "old"))
        assertEquals(EventCursor.Verdict.EPOCH_CHANGED, cursor.accept(env(1, "new")))
        assertEquals("new", cursor.epoch)
        assertEquals(1L, cursor.seq)
        assertEquals(EventCursor.Verdict.FRESH, cursor.accept(env(2, "new")))
    }

    @Test
    fun query_usesAfterAndEpoch() {
        val cursor = EventCursor()
        assertEquals("?after=0", cursor.query())
        cursor.accept(env(9, "abc"))
        assertEquals("?after=9&epoch=abc", cursor.query())
    }

    @Test
    fun reset_forgetsSeqAndEpoch() {
        val cursor = EventCursor()
        cursor.accept(env(9, "abc"))
        cursor.reset()
        assertEquals("?after=0", cursor.query())
        assertEquals(EventCursor.Verdict.FRESH, cursor.accept(env(1, "zzz")))
    }

    @Test
    fun backoff_followsOneTwoFiveTenSeconds_thenStaysAtTen() {
        assertEquals(1_000L, ReconnectBackoff.delayMs(0))
        assertEquals(2_000L, ReconnectBackoff.delayMs(1))
        assertEquals(5_000L, ReconnectBackoff.delayMs(2))
        assertEquals(10_000L, ReconnectBackoff.delayMs(3))
        assertEquals(10_000L, ReconnectBackoff.delayMs(50))
    }

    @Test
    fun backoff_inBackground_keepsGrowing_upToOneMinute() {
        val delays = (0..8).map { ReconnectBackoff.delayMs(it, foreground = false) }
        assertEquals(listOf(1_000L, 2_000L, 5_000L, 10_000L, 20_000L, 40_000L, 60_000L, 60_000L, 60_000L), delays)
    }

    @Test
    fun backoff_withoutNetwork_onlyKeepsASlowSafetyRetry() {
        for (attempt in listOf(0, 3, 50)) {
            assertEquals(ReconnectBackoff.OFFLINE_FOREGROUND_MS, ReconnectBackoff.delayMs(attempt, hasNetwork = false))
            assertEquals(
                ReconnectBackoff.OFFLINE_BACKGROUND_MS,
                ReconnectBackoff.delayMs(attempt, hasNetwork = false, foreground = false),
            )
        }
    }
}
