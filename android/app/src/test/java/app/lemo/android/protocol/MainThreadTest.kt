package app.lemo.android.protocol

import java.time.LocalDateTime
import java.time.ZoneId
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MainThreadTest {
    private val zone = ZoneId.of("America/Bogota")
    private fun at(day: Int, hour: Int, minute: Int = 0, year: Int = 2026) =
        LocalDateTime.of(year, 12, day, hour, minute).atZone(zone).toInstant().toEpochMilli()

    @Test
    fun theDayChangesAtFour() {
        assertEquals("20261223", dayOf(at(24, 3, 59), zone))
        assertEquals("20261224", dayOf(at(24, 4), zone))
        assertEquals("20261224", dayOf(at(24, 23, 59), zone))
    }

    @Test
    fun namesTheDays() {
        val now = at(24, 10)
        assertEquals("Hoy", dayLabel("20261224", now, zone))
        assertEquals("Ayer", dayLabel("20261223", now, zone))
        assertEquals("martes, 22 de diciembre", dayLabel("20261222", now, zone))
        assertEquals("lunes, 22 de diciembre de 2025", dayLabel("20251222", now, zone))
        assertEquals("raro", dayLabel("raro", now, zone))
        // De madrugada sigue siendo el día anterior.
        assertEquals("Hoy", dayLabel("20261223", at(24, 2), zone))
    }

    @Test
    fun splitsThePageIntoDays() {
        fun file(id: String, at: Long) = SessionFileEntry(SharedFile(id = id, name = id, path = "/tmp/$id"), at)
        val turns = listOf(
            SessionTurn("user", "a", at(23, 10)),
            SessionTurn("assistant", "A", at(23, 11)),
            SessionTurn("user", "b", at(24, 3, 58)),
            // Contestó pasadas las 4:00: sigue en el día de la petición.
            SessionTurn("assistant", "B", at(24, 4, 2)),
            SessionTurn("user", "c", at(24, 9)),
        )
        val days = mainDays(turns, listOf(file("1", at(23, 10, 30)), file("2", at(24, 4, 1)), file("3", at(24, 9, 1))), zone)
        assertEquals(listOf("20261223", "20261224"), days.map { it.day })
        assertEquals(listOf("a", "A", "b", "B"), days[0].messages.map { it.text })
        assertEquals(listOf("1", "2"), days[0].files.map { it.file.id })
        assertEquals(listOf("3"), days[1].files.map { it.file.id })
        assertTrue(mainDays(emptyList(), emptyList(), zone).isEmpty())
        // Un aviso abre su día aunque aún no se haya hablado.
        val notice = SessionTurn("assistant", "⏰ **Clima**\n\nLlueve", at(25, 7))
        assertEquals(listOf("20261223", "20261224", "20261225"), mainDays(turns + notice, emptyList(), zone).map { it.day })
    }

    @Test
    fun readsThePageAndTheEvent() {
        val page = LemoJson.decodeFromString(
            MainPage.serializer(),
            """{"messages":[{"role":"user","text":"hola","at":5}],"files":[],"older":"20261220","updatedAt":7}""",
        )
        assertEquals("20261220", page.older)
        assertEquals(7L, page.updatedAt)
        assertEquals(AgentEvent.MainChanged, parseAgentEvent(JsonObject(mapOf("type" to JsonPrimitive("main_changed")))))
    }
}
