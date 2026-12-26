package app.lemo.android.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class ScreenFeedTest {

    @Test
    fun onlyTheLastFrameIsPainted_andBuffersAreReused() {
        val latest = LatestFrame()
        assertNull(latest.take())
        latest.put(byteArrayOf(1, 1, 1), 3)
        latest.put(byteArrayOf(2, 2, 9), 2)
        val first = latest.take()!!
        assertEquals(2, first.length)
        assertEquals(2, first.data[0].toInt())
        assertNull(latest.take())
        // Mientras se decodifica, lo nuevo va a otro búfer.
        latest.put(byteArrayOf(3, 3, 3), 3)
        assertNotSame(first.data, latest.take()!!.data)
        latest.recycle(first)
        latest.put(byteArrayOf(4), 1)
        assertSame(first.data, latest.take()!!.data)
    }

    @Test
    fun oldHost_neverRetries() {
        val policy = StreamPolicy()
        assertNull(policy.after(404, "", 0))
        assertTrue(policy.unsupported)
    }

    @Test
    fun failures_fallBackToCaptures_waitingLonger() {
        val policy = StreamPolicy()
        assertEquals(10_000L, policy.after(409, "screen_unavailable", 0))
        assertEquals(20_000L, policy.after(0, "", 0))
        assertEquals(40_000L, policy.after(0, "screen_unavailable", 2_000))
        assertEquals(60_000L, policy.after(403, "screen_disabled", 0))
        repeat(100) { assertEquals(60_000L, policy.after(0, "", 0)) }
        assertTrue(!policy.unsupported)
    }

    @Test
    fun aStreamThatWorked_reconnectsAtOnce_andForgetsFailures() {
        val policy = StreamPolicy()
        policy.after(0, "", 0)
        policy.after(0, "", 0)
        assertEquals(0L, policy.after(0, "", 60_000))
        assertEquals(10_000L, policy.after(0, "", 0))
        assertEquals(0L, policy.after(0, "screen_resized", 100))
    }
}
