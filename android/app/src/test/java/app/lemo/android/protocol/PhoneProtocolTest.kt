package app.lemo.android.protocol

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneProtocolTest {
    private fun obj(json: String): JsonObject = LemoJson.parseToJsonElement(json).jsonObject

    @Test
    fun parsesPhoneRequestEvent() {
        val e = parseAgentEvent(
            obj("""{"type":"phone_request","id":"abc","deadline":1700000000000,"request":{"action":"tap","x":120.4,"y":300}}"""),
        )
        assertTrue(e is AgentEvent.PhoneRequestEvent)
        e as AgentEvent.PhoneRequestEvent
        assertEquals("abc", e.id)
        assertEquals(1700000000000L, e.deadline)
        val r = assertNotNullAndGet(e.request)
        assertEquals("tap", r.action)
        assertEquals(120, r.x)
        assertEquals(300, r.y)
        assertFalse(r.readOnly)
        assertTrue(r.needsControl)
    }

    @Test
    fun parsesPhoneCancel() {
        assertEquals(AgentEvent.PhoneCancel("x1"), parseAgentEvent(obj("""{"type":"phone_cancel","id":"x1"}""")))
    }

    @Test
    fun rejectsIncompleteRequests() {
        assertNull(PhoneRequest.parse(obj("""{"action":"tap","x":1}""")))
        assertNull(PhoneRequest.parse(obj("""{"action":"type","text":""}""")))
        assertNull(PhoneRequest.parse(obj("""{"action":"key","key":"power"}""")))
        assertNull(PhoneRequest.parse(obj("""{"action":"format_disk"}""")))
        // Una petición desconocida sigue llegando como evento (el móvil responde que no la entiende).
        val e = parseAgentEvent(obj("""{"type":"phone_request","id":"a","request":{"action":"nope"}}"""))
        assertTrue(e is AgentEvent.PhoneRequestEvent && e.request == null)
    }

    @Test
    fun readOnlyActions() {
        val shot = PhoneRequest.parse(obj("""{"action":"screenshot"}"""))!!
        assertTrue(shot.readOnly)
        assertFalse(shot.needsControl)
        val tree = PhoneRequest.parse(obj("""{"action":"ui_tree"}"""))!!
        assertTrue(tree.readOnly)
        assertTrue(tree.needsControl)
        val wait = PhoneRequest.parse(obj("""{"action":"wait","seconds":99}"""))!!
        assertEquals(10.0, wait.seconds, 0.0)
    }

    @Test
    fun swipeClampsDuration() {
        val r = PhoneRequest.parse(obj("""{"action":"swipe","x":1,"y":2,"x2":3,"y2":4,"duration_ms":99999}"""))!!
        assertEquals(3000L, r.durationMs)
        assertEquals(3, r.x2)
    }

    @Test
    fun scaleMapsBetweenShotAndScreen() {
        val s = PhoneScale(1080, 2400)
        assertEquals(1280, s.shotHeight)
        assertEquals(576, s.shotWidth)
        val (x, y) = s.toScreen(288, 640)
        assertEquals(540f, x, 1f)
        assertEquals(1200f, y, 1f)
        assertEquals(Pair(288, 640), s.toShot(540, 1200))
        // Fuera de la pantalla se recorta al borde.
        val (bx, by) = s.toScreen(5000, -3)
        assertEquals(1079f, bx, 0.01f)
        assertEquals(0f, by, 0.01f)
    }

    @Test
    fun smallScreensAreNotUpscaled() {
        val s = PhoneScale(720, 1280)
        assertEquals(1f, s.factor, 0f)
        assertEquals(720, s.shotWidth)
    }

    @Test
    fun formatsUiTreeInShotCoordinates() {
        val s = PhoneScale(1080, 2400)
        val text = formatUiTree(
            "WhatsApp",
            listOf(
                UiNode("Botón", "Enviar", 980, 2200, 1080, 2300, clickable = true),
                UiNode("Campo", "", 0, 2200, 900, 2300, editable = true, focused = true),
            ),
            s,
        )
        assertTrue(text.startsWith("App en pantalla: WhatsApp. Captura de 576×1280 px."))
        assertTrue(text.contains("- Botón «Enviar» en (549,1200) 53×53 [tocable]"))
        assertTrue(text.contains("[editable, con foco]"))
    }

    @Test
    fun emptyUiTreeExplainsWhy() {
        val text = formatUiTree("", emptyList(), PhoneScale(1080, 1920))
        assertTrue(text.contains("desconocida"))
        assertTrue(text.contains("No hay elementos legibles"))
    }

    private fun <T> assertNotNullAndGet(v: T?): T {
        assertNotNull(v)
        return v!!
    }
}
