package app.lemo.android.protocol

import java.util.Calendar
import org.junit.Assert.assertEquals
import org.junit.Test

class TaskTextTest {

    // ---------- describe(): mismos textos que el escritorio (tasks-panel.ts, scheduleText) ----------

    @Test
    fun once_showsDayMonthAndTime() {
        assertEquals(
            "Una vez, el 12/12 a las 08:00",
            TaskSchedule(kind = "once", at = "2026-12-12T08:00").describe(),
        )
    }

    @Test
    fun once_withoutValidDate_isJustOnce() {
        assertEquals("Una vez", TaskSchedule(kind = "once").describe())
        assertEquals("Una vez", TaskSchedule(kind = "once", at = "mañana").describe())
    }

    @Test
    fun daily_withoutDays_isEveryDay() {
        assertEquals("Cada día a las 08:00", TaskSchedule(kind = "daily", time = "08:00").describe())
        assertEquals("Cada día a las 08:00", TaskSchedule(kind = "daily", time = "08:00", days = emptyList()).describe())
        assertEquals(
            "Cada día a las 08:00",
            TaskSchedule(kind = "daily", time = "08:00", days = listOf(0, 1, 2, 3, 4, 5, 6)).describe(),
        )
    }

    @Test
    fun daily_weekdaysAndWeekends_getShortNames() {
        assertEquals(
            "De lunes a viernes a las 09:30",
            TaskSchedule(kind = "daily", time = "09:30", days = listOf(5, 4, 3, 2, 1)).describe(),
        )
        assertEquals("Sábados y domingos a las 09:30", TaskSchedule(kind = "daily", time = "09:30", days = listOf(6, 0)).describe())
    }

    @Test
    fun daily_someDays_areListed() {
        assertEquals("Los martes a las 08:00", TaskSchedule(kind = "daily", time = "08:00", days = listOf(2)).describe())
        assertEquals(
            "Los lunes, miércoles y viernes a las 08:00",
            TaskSchedule(kind = "daily", time = "08:00", days = listOf(5, 1, 3)).describe(),
        )
        assertEquals("Los lunes y miércoles a las 08:00", TaskSchedule(kind = "daily", time = "08:00", days = listOf(1, 3)).describe())
    }

    @Test
    fun interval_usesMinutesHoursAndDays() {
        assertEquals("Cada 30 min", TaskSchedule(kind = "interval", minutes = 30).describe())
        assertEquals("Cada 90 min", TaskSchedule(kind = "interval", minutes = 90).describe())
        assertEquals("Cada hora", TaskSchedule(kind = "interval", minutes = 60).describe())
        assertEquals("Cada 2 h", TaskSchedule(kind = "interval", minutes = 120).describe())
        assertEquals("Cada día", TaskSchedule(kind = "interval", minutes = 1440).describe())
        assertEquals("Cada 2 días", TaskSchedule(kind = "interval", minutes = 2880).describe())
    }

    @Test
    fun unknownKind_doesNotCrash() {
        assertEquals("Horario no reconocido", TaskSchedule(kind = "weekly").describe())
        assertEquals("Horario no reconocido", TaskSchedule(kind = "interval").describe())
        assertEquals("Horario no reconocido", TaskSchedule().describe())
    }

    // ---------- relativeWhen(): hoy / mañana / ayer / día y mes ----------
    // Calendario local en ambos lados, así que el resultado no depende de la zona del equipo de pruebas.

    /** 11 de diciembre de 2026 (viernes) a las 10:00, hora local. */
    private val now = at(2026, Calendar.DECEMBER, 11, 10, 0)

    @Test
    fun relativeWhen_sameDay_isToday() {
        assertEquals("hoy 08:00", relativeWhen(at(2026, Calendar.DECEMBER, 11, 8, 0), now))
    }

    @Test
    fun relativeWhen_nextDay_isTomorrow() {
        assertEquals("mañana 08:00", relativeWhen(at(2026, Calendar.DECEMBER, 12, 8, 0), now))
    }

    @Test
    fun relativeWhen_previousDay_isYesterday() {
        assertEquals("ayer 20:05", relativeWhen(at(2026, Calendar.DECEMBER, 10, 20, 5), now))
    }

    @Test
    fun relativeWhen_otherDay_showsWeekdayDayAndMonth() {
        // 14 de diciembre de 2026 es lunes.
        assertEquals("lun 14/12 08:00", relativeWhen(at(2026, Calendar.DECEMBER, 14, 8, 0), now))
    }

    @Test
    fun relativeWhen_pastDayBeforeYesterday_showsDate() {
        // 9 de diciembre de 2026 es miércoles.
        assertEquals("mié 09/12 07:30", relativeWhen(at(2026, Calendar.DECEMBER, 9, 7, 30), now))
    }

    private fun at(year: Int, month: Int, day: Int, hour: Int, minute: Int): Long =
        Calendar.getInstance().apply {
            clear()
            set(year, month, day, hour, minute)
        }.timeInMillis
}
