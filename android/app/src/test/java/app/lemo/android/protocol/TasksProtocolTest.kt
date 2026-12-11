package app.lemo.android.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TasksProtocolTest {

    @Test
    fun tasksResponse_toleratesUnknownKindAndExtraFields() {
        val json = """
            {"items":[{"id":"t1","title":"Precio","prompt":"revisa","schedule":{"kind":"weekly","until":"x"},
            "notify":"auto","enabled":true,"createdAt":1,"updatedAt":2,"nextRunAt":null,"lastRunAt":null,
            "lastStatus":null,"sessionId":null,"running":false,"futuro":true}],
            "timeZone":"America/Bogota","now":"2026-12-11T10:00","weekday":5}
        """.trimIndent()

        val response = LemoJson.decodeFromString(TasksResponse.serializer(), json)

        assertEquals(1, response.items.size)
        val task = response.items[0]
        assertEquals("weekly", task.schedule.kind)
        assertEquals("Horario no reconocido", task.schedule.describe())
        assertNull(task.nextRunAt)
        assertNull(task.sessionId)
        assertFalse(task.running)
        assertEquals("America/Bogota", response.timeZone)
    }

    @Test
    fun scheduledTask_readsSchedulesOfEveryKind() {
        val json = """
            {"items":[
              {"id":"a","schedule":{"kind":"once","at":"2026-12-12T08:00"},"nextRunAt":1765526400000},
              {"id":"b","schedule":{"kind":"daily","time":"08:00","days":[1,2,3,4,5]}},
              {"id":"c","schedule":{"kind":"interval","minutes":30},"lastStatus":"error","lastError":"sin red"}
            ],"timeZone":"UTC","now":"","weekday":0}
        """.trimIndent()

        val items = LemoJson.decodeFromString(TasksResponse.serializer(), json).items

        assertEquals("Una vez, el 12/12 a las 08:00", items[0].schedule.describe())
        assertEquals(1765526400000L, items[0].nextRunAt)
        assertEquals("De lunes a viernes a las 08:00", items[1].schedule.describe())
        assertEquals("Cada 30 min", items[2].schedule.describe())
        assertEquals("error", items[2].lastStatus)
        assertEquals("sin red", items[2].lastError)
    }

    @Test
    fun taskPatch_sendsOnlyTheFieldsSet() {
        assertEquals("{\"enabled\":false}", TaskPatch(enabled = false).toJson())
        assertEquals("{\"enabled\":true}", TaskPatch(enabled = true).toJson())
        assertEquals("{}", TaskPatch().toJson())
    }

    @Test
    fun taskRuns_decodeShotsAndRunningState() {
        val json = """
            {"items":[{"id":"r1","taskId":"t1","trigger":"manual","startedAt":10,"endedAt":null,
            "status":"running","summary":"","notified":false,"sessionId":"s1","actions":["Abriendo example.com"],
            "shots":[{"n":0,"at":11,"label":"Abriendo example.com","width":800,"height":600}]}]}
        """.trimIndent()

        val run = LemoJson.decodeFromString(TaskRunsResponse.serializer(), json).items.single()

        assertEquals("running", run.status)
        assertNull(run.endedAt)
        assertEquals("s1", run.sessionId)
        assertEquals(listOf("Abriendo example.com"), run.actions)
        assertEquals(0, run.shots.single().n)
        assertEquals(800, run.shots.single().width)
        assertTrue(run.shots.isNotEmpty())
    }

    @Test
    fun taskRunStarted_readsSessionId() {
        val started = LemoJson.decodeFromString(TaskRunStarted.serializer(), """{"sessionId":"abc"}""")
        assertEquals("abc", started.sessionId)
    }
}
