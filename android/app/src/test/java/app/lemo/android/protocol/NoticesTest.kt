package app.lemo.android.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class NoticesTest {
    private fun read(text: String, role: String = "assistant") = readNotice(SessionTurn(role, text, 1))

    @Test
    fun readsWhatTheDesktopWrites() {
        // Los mismos textos que comprueba scripts/test-errands.ts.
        assertEquals(
            Notice(NoticeKind.ERRAND, "Vuelos a Cali ida", "encargo-1", "terminado", "Hay **tres**.\n\nEl mejor sale a las 7."),
            read("📋 [Vuelos a Cali ida](lemo://chat/encargo-1) · terminado\n\nHay **tres**.\n\nEl mejor sale a las 7."),
        )
        assertEquals(Notice(NoticeKind.ERRAND, "Privado", null, "sin terminar", "Sin red."), read("📋 **Privado** · sin terminar\n\nSin red."))
        assertEquals(Notice(NoticeKind.TASK, "Clima", null, "", "Llueve."), read("⏰ **Clima**\n\nLlueve."))
    }

    @Test
    fun readsWhatBotsWriteToEachOther() {
        // Los mismos textos que comprueba scripts/test-relay.ts.
        val sent = read("📨 [Finanzas](lemo://chat/bot-fin001)\n\nRevisa esto")!!
        assertEquals(Notice(NoticeKind.SENT, "Finanzas", "bot-fin001", "", "Revisa esto"), sent)
        val answer = "💬 [Finanzas](lemo://chat/bot-fin001) · contestó\n\n300 €"
        assertEquals(Notice(NoticeKind.MESSAGE, "Finanzas", "bot-fin001", "contestó", "300 €"), read(answer))
        assertEquals("la que hace seguir ocupa el sitio de un mensaje del usuario", read(answer), read(answer, role = "user"))
        val asks = read("💬 [Lemo](lemo://chat/principal)\n\n¿Cuánto fue?", role = "user")!!
        assertEquals(listOf("Para Finanzas", "Finanzas", "De Lemo"), listOf(sent.name, read(answer)!!.name, asks.name))
        assertNull(read("📨 [Finanzas](lemo://chat/bot-fin001)\n\nRevisa esto", role = "user"))
        assertNull(read("💬 hola", role = "user"))
        assertEquals(listOf("«Lemo» ya te contestó", "📋 Vuelos"), listOf("💬 Lemo", "📋 Vuelos").map(::noticeToast))
        // Lo que un bot manda con su respuesta va en su tarjeta, no suelto antes.
        val file = SessionFileEntry(SharedFile(id = "f", name = "a.pdf", path = "/a.pdf", size = 1, machine = "host"), at = 5)
        assertEquals(listOf(1), mergeHistory(listOf(SessionTurn("user", answer, 5)), listOf(file)).map { it.files.size })
    }

    @Test
    fun eachThreadShowsWhoWorksForIt() {
        val event = parseAgentEvent(
            parseEnvelope(
                """{"seq":1,"epoch":"e","sessionId":"principal","event":{"type":"errands","list":[{"id":"encargo-1","title":"Vuelos"}],""" +
                    """"bots":[{"id":"m1","title":"Finanzas","label":"Espera a Redactor","bot":{"thread":"bot-a","from":"principal"}},{"id":"m2","title":"Redactor","bot":{"thread":"bot-b","from":"bot-a"}}]}}""",
            ).event,
        ) as AgentEvent.Errands
        assertEquals(listOf("encargo-1", "bot-a"), errandsIn(MAIN_ID, event.list).map { it.chat })
        assertEquals(listOf("m2"), errandsIn("bot-a", event.list).map { it.id })
        assertEquals(emptyList<ErrandView>(), errandsIn(null, event.list))
        val all = listOf(PendingApproval("a", "bot-b"))
        fun who(chat: String) = pendingFor(all, chat, event.list) { it.sessionId }.map { it.second }
        assertEquals(listOf("Bot · Redactor"), who(MAIN_ID))
        assertEquals(listOf("Bot · Redactor"), who("bot-a"))
        assertEquals(listOf(null), who("bot-b"))
        assertEquals(AgentEvent.BotMessage("user", "hola"), parseAgentEvent(parseEnvelope("""{"seq":2,"epoch":"e","sessionId":"bot-a","event":{"type":"bot_message","role":"user","text":"hola"}}""").event))
    }

    @Test
    fun aBotsErrandsShowInItsThread() {
        val id = "bot-fin001-encargo-mab12-0f0f0f"
        val errands = listOf(ErrandView(id, "Facturas", bot = BotWork(id, "bot-fin001")), ErrandView("encargo-1", "Vuelos"))
        assertEquals(listOf(id), errandsIn("bot-fin001", errands).map { it.chat })
        assertEquals(listOf("encargo-1"), errandsIn(MAIN_ID, errands).map { it.chat })
        assertEquals(listOf(false, false), errands.map { it.byBot })
        fun who(chat: String) = pendingFor(listOf(PendingApproval("a", id)), chat, errands) { it.sessionId }.map { it.second }
        assertEquals(listOf("Encargo · Facturas"), who("bot-fin001"))
        assertEquals("la principal ve lo que espera al usuario en cualquiera", listOf("Encargo · Facturas"), who(MAIN_ID))
        assertEquals(listOf(null), who(id))
        assertEquals("Mira\n\ntodo", shownRequest("[Encargo desde la conversación de Mis · cuentas · vie, 00:10] El usuario puede no estar.\n\nMira\n\ntodo"))
    }

    @Test
    fun backGoesToWhereItWasOpened() {
        val errand = "bot-fin001-encargo-mab12-0f0f0f"
        assertEquals(listOf(MAIN_ID), trailTo("bot-fin001", MAIN_ID, emptyList()))
        assertEquals(listOf(MAIN_ID, "bot-fin001"), trailTo(errand, "bot-fin001", listOf(MAIN_ID)))
        assertEquals("de un encargo a otra cosa, se vuelve al bot", listOf("bot-fin001"), trailTo("suelta", errand, listOf("bot-fin001")))
        assertEquals("sin dar vueltas", emptyList<String>(), trailTo(MAIN_ID, "bot-fin001", listOf(MAIN_ID)))
        assertEquals(emptyList<String>(), trailTo("suelta", null, emptyList()))
        assertEquals("de un chat a su bot, se vuelve al chat", listOf("suelta"), trailTo("bot-fin001", "suelta", emptyList()))
    }

    @Test
    fun normalMessagesAreNotNotices() {
        assertNull(read("📋 Tu lista:\n\n- pan"))
        assertNull(read("Hola"))
        assertNull("lo que escribe el usuario nunca es un aviso", read("⏰ **Clima**\n\nLlueve.", role = "user"))
        assertNull(read("📋 [X](https://ejemplo.com) · terminado\n\ntexto"))
    }

    @Test
    fun hidesTheNoteForTheModel() {
        val note = "[Encargo desde la conversación principal · vie, 00:10] El usuario puede no estar.\nHazlo entero aquí.\n\n"
        assertEquals("Busca vuelos\n\n- baratos", shownRequest(note + "Busca vuelos\n\n- baratos"))
        assertEquals("Mira el tiempo", shownRequest("[Tarea programada «El · clima» · 2026-12-25T07:00] Se ejecuta sola.\n\nMira el tiempo"))
        assertEquals("[Nota] hola\n\nadiós", shownRequest("[Nota] hola\n\nadiós"))
    }

    @Test
    fun theMainThreadAlsoShowsWhatItsErrandsAsk() {
        val errands = listOf(ErrandView("encargo-1", "Vuelos"))
        val all = listOf(PendingApproval("a", MAIN_ID), PendingApproval("b", "encargo-1"), PendingApproval("c", "otra"))
        fun ids(chat: String?) = pendingFor(all, chat, errands) { it.sessionId }.map { (item, errand) -> item.id to errand }
        assertEquals(listOf("a" to null, "b" to "Encargo · Vuelos"), ids(MAIN_ID))
        assertEquals(listOf("b" to null), ids("encargo-1"))
        assertEquals(listOf("c" to null), ids("otra"))
        assertEquals(emptyList<Any>(), ids(null))
    }

    @Test
    fun readsTheListOfErrands() {
        val event = parseEnvelope(
            """{"seq":1,"epoch":"e","sessionId":"principal","event":{"type":"errands","list":[{"id":"encargo-1","title":"Vuelos","state":"asking","label":"Espera tu respuesta","startedAt":5,"linked":false,"nuevo":1}]}}""",
        ).event
        assertEquals(AgentEvent.Errands(listOf(ErrandView("encargo-1", "Vuelos", "asking", "Espera tu respuesta", 5, false))), parseAgentEvent(event))
        // Un portátil anterior no los manda.
        assertNull(LemoJson.decodeFromString(BrainStatus.serializer(), "{}").errands)
    }
}
