package app.lemo.android.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BotsTest {
    private fun entry(id: String, at: Long) = BotEntry(Bot(id = id, name = id), SessionSummary(id, updatedAt = at))

    @Test
    fun tellsBotsFromTheOtherConversations() {
        assertTrue(isBotId("bot-abc123"))
        for (id in listOf(null, "", "bot-ABC123", "bot-abc123-20261225-host", "robot-abc123", "principal")) assertFalse(isBotId(id))
        assertTrue(isThread("bot-abc123"))
        assertTrue(isThread(MAIN_ID))
        assertFalse(isThread("encargo-1"))
        assertFalse(isThread(null))
    }

    @Test
    fun readsTheListAndIgnoresWhatItDoesNotKnow() {
        val json = """{"items":[{"bot":{"id":"bot-abc123","name":"Finanzas","color":"#0d9488","instructions":"Facturas","provider":"custom",
            "model":"m","vision":false,"effort":"high","createdAt":1,"updatedAt":2,"nuevo":true},
            "session":{"id":"bot-abc123","title":"Finanzas","createdAt":1,"updatedAt":5,"messageCount":2,"provider":"custom","model":"m","preview":"Hecho."}}]}"""
        val (bot, session) = LemoJson.decodeFromString(AgentBotsResponse.serializer(), json).items.single()
        assertEquals(Bot("bot-abc123", "Finanzas", "#0d9488", null, "Facturas", "custom", "m", false, "high", 1, 2), bot)
        assertEquals("Hecho.", session.preview)
    }

    @Test
    fun whatIsNotSetIsNotSent() {
        val sent = LemoJson.encodeToString(Bot.serializer(), Bot(name = "Viajes", color = "#3b82f6", instructions = "Vuelos"))
        assertEquals("""{"name":"Viajes","color":"#3b82f6","instructions":"Vuelos"}""", sent)
    }

    @Test
    fun aNewOneGetsTheLeastUsedColor() {
        assertEquals(BOT_COLORS[0], freeBotColor(emptyList()))
        assertEquals(BOT_COLORS[1], freeBotColor(listOf(Bot(color = BOT_COLORS[0]))))
        assertEquals(BOT_COLORS[2], freeBotColor((BOT_COLORS + BOT_COLORS).filterIndexed { i, _ -> i != 2 }.map { Bot(color = it) }))
    }

    @Test
    fun theLastOneTalkedToGoesFirst() {
        val list = listOf(entry("bot-aaaaaa", 5), entry("bot-bbbbbb", 3))
        assertEquals(listOf("bot-bbbbbb", "bot-aaaaaa"), list.withSession(SessionSummary("bot-bbbbbb", updatedAt = 9)).map { it.bot.id })
        assertEquals("un aviso atrasado no lo echa atrás", list, list.withSession(SessionSummary("bot-aaaaaa", updatedAt = 1)))
        assertEquals("uno que no conoce no se inventa", list, list.withSession(SessionSummary("bot-cccccc", updatedAt = 9)))
    }

    @Test
    fun theEventSaysTheyChanged() {
        val e = parseEnvelope("""{"seq":1,"epoch":"e","sessionId":"","at":1,"event":{"type":"bots_changed"}}""")
        assertEquals(AgentEvent.BotsChanged, parseAgentEvent(e.event))
        assertNull(AgentBotsResponse().items.firstOrNull())
    }
}
