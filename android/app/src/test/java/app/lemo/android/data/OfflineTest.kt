package app.lemo.android.data

import org.junit.Assert.assertEquals
import org.junit.Test

class OfflineTest {

    @Test
    fun tellsNoInternetFromHostDownAndDoesNotBlinkWhileRetrying() {
        val states = listOf(
            LinkState.Connecting to Offline.NONE,
            LinkState.Live to Offline.NONE,
            LinkState.Retrying(2) to Offline.HOST_DOWN,
            LinkState.Connecting to Offline.HOST_DOWN,
            LinkState.NoNetwork to Offline.NO_INTERNET,
            LinkState.Connecting to Offline.NO_INTERNET,
            LinkState.Live to Offline.NONE,
            LinkState.Stopped to Offline.NONE,
        )
        var current = Offline.NONE
        for ((link, expected) in states) {
            current = nextOffline(current, link)
            assertEquals("$link", expected, current)
        }
    }
}
