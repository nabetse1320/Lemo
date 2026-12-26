package app.lemo.android.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GroupsTest {
    private val ana = Bot(id = "bot-aaaaaa", name = "Ana")
    private val anaMaria = Bot(id = "bot-bbbbbb", name = "Ana María")
    private val english = Bot(id = "bot-cccccc", name = "Inglés")

    private fun parse(event: String) = parseAgentEvent(parseEnvelope("""{"seq":1,"epoch":"e","sessionId":"grupo-abc123","at":1,"event":$event}""").event)

    @Test
    fun tellsGroupsFromTheOtherConversations() {
        assertTrue(isGroupId("grupo-abc123"))
        for (id in listOf(null, "", "grupo-ABC123", "grupo-abc123-20261225-host", "bot-abc123", "principal")) assertFalse(isGroupId(id))
        assertTrue(isThread("grupo-abc123"))
        assertFalse(isBotId("grupo-abc123"))
    }

    @Test
    fun readsTheListNextToTheBots() {
        val json = """{"items":[],"groups":[{"group":{"id":"grupo-abc123","name":"Casa","members":["bot-aaaaaa","bot-cccccc"],"instructions":"Los gastos",
            "replies":"named","shared":true,"createdAt":1,"updatedAt":2},"session":{"id":"grupo-abc123","title":"Casa","updatedAt":5,"messageCount":2}}]}"""
        val (group, session) = LemoJson.decodeFromString(AgentBotsResponse.serializer(), json).groups!!.single()
        assertEquals(Group("grupo-abc123", "Casa", listOf("bot-aaaaaa", "bot-cccccc"), "Los gastos", REPLIES_NAMED, 1, 2), group)
        assertEquals(2, session.messageCount)
        assertNull("un portátil anterior no los tiene", LemoJson.decodeFromString(AgentBotsResponse.serializer(), """{"items":[]}""").groups)
    }

    @Test
    fun aNewOneIsSentWithoutId() {
        val sent = LemoJson.encodeToString(Group.serializer(), Group(name = "Casa", members = listOf("bot-aaaaaa", "bot-cccccc")))
        assertEquals("""{"name":"Casa","members":["bot-aaaaaa","bot-cccccc"]}""", sent)
    }

    @Test
    fun namesTheOnesThatStillExist() {
        val group = Group(members = listOf(english.id, "bot-zzzzzz", ana.id))
        assertEquals(listOf(english, ana), group.membersOf(listOf(ana, anaMaria, english)))
        assertEquals("Inglés, Ana y Ana María", joinNames(listOf(english, ana, anaMaria)))
        assertEquals("Inglés y Ana", joinNames(listOf(english, ana)))
        assertEquals("Ana", joinNames(listOf(ana)))
        assertEquals("", joinNames(emptyList()))
    }

    @Test
    fun saysWhoSaidIt() {
        val saved = "🗣 [Ana María](lemo://chat/bot-bbbbbb)\n\nSon **300 €**.\n\nY ya."
        assertEquals(Who("bot-bbbbbb", "Ana María") to "Son **300 €**.\n\nY ya.", readSpeaker(saved))
        assertEquals("Ana María: Son **300 €**.\n\nY ya.", withSpeakerName(saved))
        for (other in listOf("Son 300 €.", "Dijo:\n🗣 [Ana](lemo://chat/bot-aaaaaa)\n\nHola", "🗣 [Ana](https://x.com)\n\nHola")) {
            assertEquals(null to other, readSpeaker(other))
            assertEquals(other, withSpeakerName(other))
        }
    }

    @Test
    fun suggestsNamesWhileTypingOne() {
        val members = listOf(ana, anaMaria, english)
        fun names(text: String, caret: Int = text.length) = mentionAt(text, caret, members, EVERYONE)?.names
        assertEquals(listOf("Ana", "Ana María", "Inglés", "todos"), names("@"))
        assertEquals(listOf("Inglés"), names("Oye @ing"))
        assertEquals("el que ya está entero no se sugiere", listOf("Ana María"), names("@ana"))
        assertEquals(listOf("Ana María"), names("@Ana m"))
        assertEquals(listOf("todos"), names("(@to"))
        assertNull("un correo no llama a nadie", names("yo@an"))
        assertNull(names("@ana, mira"))
        assertNull(names("hola"))
        assertEquals("cuenta lo que hay antes del cursor", listOf("Inglés"), names("@in luego", 3))
        assertNull("sin bots", mentionAt("@", 1, emptyList()))
        assertEquals("fuera de un grupo, sin «todos»", listOf("Ana", "Ana María"), mentionAt("Dile a @a", 9, members)?.names)
        assertEquals("desde un bot, también Lemo", listOf("Lemo"), mentionAt("Díselo a @le", 12, members, MAIN_TITLE)?.names)
    }

    @Test
    fun completesTheName() {
        val text = "Oye @ing qué tal"
        val mention = mentionAt(text, 8, listOf(ana, english))!!
        assertEquals("Oye @Inglés qué tal" to 12, mention.complete(text, 8, "Inglés"))
        assertEquals("@todos " to 7, mentionAt("@", 1, listOf(ana), EVERYONE)!!.complete("@", 1, EVERYONE))
    }

    @Test
    fun theEventsSayWhoSpeaksAndWhetherMoreFollow() {
        assertEquals(AgentEvent.SpeakerTurn(Who("bot-aaaaaa", "Ana")), parse("""{"type":"speaker","bot":"bot-aaaaaa","name":"Ana","color":"#0d9488"}"""))
        assertEquals(AgentEvent.MessageDone("Hola", "Hola", more = true), parse("""{"type":"message_done","text":"Hola","rest":"Hola","more":true}"""))
        assertEquals(AgentEvent.MessageDone("Hola", ""), parse("""{"type":"message_done","text":"Hola","rest":""}"""))
    }

    @Test
    fun theLastOneTalkedToGoesFirst() {
        val list = listOf("grupo-aaaaaa" to 5L, "grupo-bbbbbb" to 3L).map { (id, at) -> GroupEntry(Group(id), SessionSummary(id, updatedAt = at)) }
        assertEquals(listOf("grupo-bbbbbb", "grupo-aaaaaa"), list.withSession(SessionSummary("grupo-bbbbbb", updatedAt = 9)).map { it.group.id })
        assertEquals("un aviso atrasado no lo echa atrás", list, list.withSession(SessionSummary("grupo-aaaaaa", updatedAt = 1)))
    }
}
