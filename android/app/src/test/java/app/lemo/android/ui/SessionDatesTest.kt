package app.lemo.android.ui

import java.time.LocalDateTime
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Test

class SessionDatesTest {
    private val zone = ZoneId.of("America/Bogota")
    private fun at(text: String) = LocalDateTime.parse(text).atZone(zone).toInstant().toEpochMilli()

    // Lunes.
    private val now = at("2026-12-21T09:30:00")
    private fun group(text: String) = dateGroup(at(text), now, zone)
    private fun time(text: String) = rowTime(at(text), now, zone)

    @Test
    fun groupsByCalendarDayAndThenByMonth() {
        assertEquals("Hoy", group("2026-12-21T00:01:00"))
        // Hace menos de 24 horas, pero de ayer.
        assertEquals("Ayer", group("2026-12-20T23:59:00"))
        assertEquals("Últimos 7 días", group("2026-12-19T10:00:00"))
        assertEquals("Últimos 7 días", group("2026-12-15T10:00:00"))
        assertEquals("Diciembre", group("2026-12-14T10:00:00"))
        assertEquals("Noviembre", group("2026-11-30T10:00:00"))
        assertEquals("Diciembre de 2025", group("2025-12-21T10:00:00"))
        assertEquals("Sin fecha", dateGroup(0L, now, zone))
    }

    @Test
    fun theRowSaysOnlyWhatItsGroupDoesNot() {
        assertEquals("ahora", time("2026-12-21T09:29:40"))
        assertEquals("5 min", time("2026-12-21T09:25:00"))
        assertEquals("07:05", time("2026-12-21T07:05:00"))
        assertEquals("23:59", time("2026-12-20T23:59:00"))
        assertEquals("sábado", time("2026-12-19T10:00:00"))
        assertEquals("14 dic", time("2026-12-14T10:00:00"))
        assertEquals("", rowTime(0L, now, zone))
    }

    @Test
    fun aHostClockAheadCountsAsToday() {
        assertEquals("Hoy", group("2026-12-22T00:10:00"))
        assertEquals("ahora", time("2026-12-22T00:10:00"))
    }
}
