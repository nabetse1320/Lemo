package app.lemo.android.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AgentEventParsingTest {
    @Test
    fun savedProvidersSupportOldAndNewHosts() {
        val old = LemoJson.decodeFromString(BrainStatus.serializer(), """{"provider":"chatgpt"}""")
        assertTrue(old.connectedProviders == null)
        val current = LemoJson.decodeFromString(BrainStatus.serializer(), """
            {"connectedProviders":["chatgpt","openai"],"ai":{"override":true,"effort":"low","providers":[
                {"id":"openai","label":"OpenAI","model":"test","efforts":["high"],"effort":"high"},
                {"id":"chatgpt","label":"ChatGPT","model":"test","efforts":[]}
            ]}}
        """)
        assertEquals(listOf("chatgpt","openai"), current.connectedProviders)
        assertEquals(listOf("high","auto"), current.ai?.providers?.map { it.effort })
    }


    private fun eventOf(json: String): AgentEvent {
        val envelope = parseEnvelope(
            """{"seq":7,"epoch":"e1","sessionId":"s1","at":1000,"event":$json}""",
        )
        assertEquals("s1", envelope.sessionId)
        return parseAgentEvent(envelope.event)
    }

    @Test
    fun envelope_parsesSeqEpochAndSession() {
        val env = parseEnvelope("""{"seq":12,"epoch":"abc","sessionId":"","at":5,"event":{"type":"resync"}}""")
        assertEquals(12L, env.seq)
        assertEquals("abc", env.epoch)
        assertEquals("", env.sessionId)
    }

    @Test
    fun state() {
        assertEquals(AgentEvent.State("thinking"), eventOf("""{"type":"state","state":"thinking"}"""))
    }

    @Test
    fun textDelta() {
        assertEquals(AgentEvent.TextDelta("Hola "), eventOf("""{"type":"text_delta","text":"Hola "}"""))
    }

    @Test
    fun progressAndAction() {
        assertEquals(AgentEvent.Progress("Buscando…"), eventOf("""{"type":"progress","text":"Buscando…"}"""))
        assertEquals(AgentEvent.Action("Clic en (512, 300)"), eventOf("""{"type":"action","label":"Clic en (512, 300)"}"""))
    }

    @Test
    fun messageDone() {
        assertEquals(AgentEvent.MessageDone("Listo"), eventOf("""{"type":"message_done","text":"Listo"}"""))
    }

    @Test
    fun decisionOptions() {
        assertEquals(
            AgentEvent.ApprovalRequest("q1", "¿Formato?", choices = listOf("PDF", "HTML")),
            eventOf("""{"type":"approval_request","id":"q1","summary":"¿Formato?","choices":["PDF","HTML"]}"""),
        )
    }

    @Test
    fun approvalRequestAndResolved() {
        assertEquals(
            AgentEvent.ApprovalRequest("ap1", "Ejecutar un comando\nls -la"),
            eventOf("""{"type":"approval_request","id":"ap1","summary":"Ejecutar un comando\nls -la"}"""),
        )
        assertEquals(AgentEvent.ApprovalResolved("ap1", true), eventOf("""{"type":"approval_resolved","id":"ap1","allow":true}"""))
    }

    @Test
    fun remoteScreen() {
        val ev = eventOf(
            """{"type":"remote_screen","dataUrl":"data:image/jpeg;base64,AAAA","hostName":"antix","width":1366,"height":768}""",
        )
        assertEquals(AgentEvent.RemoteScreen("data:image/jpeg;base64,AAAA", "antix", 1366, 768), ev)
    }

    @Test
    fun screenTarget() {
        assertEquals(AgentEvent.ScreenTarget("host", "antix"), eventOf("""{"type":"screen_target","target":"host","label":"antix"}"""))
    }

    @Test
    fun fileShared() {
        val ev = eventOf(
            """{"type":"file_shared","file":{"id":"f1","name":"informe.pdf","size":2048,"machine":"host","path":"/home/u/lemo/informe.pdf","hostName":"antix"}}""",
        )
        assertEquals(
            AgentEvent.FileShared(SharedFile("f1", "informe.pdf", 2048L, "host", "/home/u/lemo/informe.pdf", "antix")),
            ev,
        )
    }

    @Test
    fun conversationResetNoticeAndError() {
        assertEquals(AgentEvent.ConversationReset("Nueva conversación"), eventOf("""{"type":"conversation_reset","reason":"Nueva conversación"}"""))
        assertEquals(AgentEvent.Notice("Ahora hablas con otro equipo"), eventOf("""{"type":"notice","text":"Ahora hablas con otro equipo"}"""))
        assertEquals(AgentEvent.Error("Sin saldo"), eventOf("""{"type":"error","message":"Sin saldo"}"""))
    }

    @Test
    fun sessionUpdated() {
        val ev = eventOf(
            """{"type":"session_updated","session":{"id":"s1","title":"Hola","createdAt":1,"updatedAt":2,"messageCount":4,"provider":"anthropic","model":"m"}}""",
        )
        assertEquals(
            AgentEvent.SessionUpdated(SessionSummary("s1", "Hola", 1L, 2L, 4, "anthropic", "m")),
            ev,
        )
    }

    @Test
    fun notification() {
        assertEquals(
            AgentEvent.Notification("n1", "Informe listo", "La tarea de ayer terminó", "t9"),
            eventOf("""{"type":"notification","id":"n1","title":"Informe listo","text":"La tarea de ayer terminó","taskId":"t9"}"""),
        )
        // taskId es opcional: sin él queda vacío.
        assertEquals(
            AgentEvent.Notification("n2", "Hola", "Mundo", ""),
            eventOf("""{"type":"notification","id":"n2","title":"Hola","text":"Mundo"}"""),
        )
    }

    @Test
    fun tasksChangedIsGlobalAndIgnorable() {
        assertEquals(AgentEvent.TasksChanged, eventOf("""{"type":"tasks_changed"}"""))
    }

    @Test
    fun memoriesSaved() {
        assertEquals(
            AgentEvent.MemoriesSaved(listOf(SavedMemory("m1", "[Zumbi] Usa Laravel", 9), SavedMemory("m2", "Le gusta el té"))),
            eventOf("""{"type":"memories_saved","items":[{"id":"m1","text":"[Zumbi] Usa Laravel","createdAt":8,"updatedAt":9},{"id":"m2","text":"Le gusta el té"}]}"""),
        )
        assertTrue(eventOf("""{"type":"memories_saved"}""") is AgentEvent.Unknown)
    }

    @Test
    fun resync() {
        assertEquals(AgentEvent.Resync, eventOf("""{"type":"resync"}"""))
    }

    @Test
    fun unknownTypeAndMalformedPayloadDoNotThrow() {
        assertEquals(AgentEvent.Unknown("futuro"), eventOf("""{"type":"futuro","x":1}"""))
        // file_shared sin el objeto "file": no debe lanzar, cae en Unknown.
        assertTrue(eventOf("""{"type":"file_shared"}""") is AgentEvent.Unknown)
    }

    @Test
    fun unknownFieldsAreIgnored() {
        assertEquals(AgentEvent.TextDelta("ok"), eventOf("""{"type":"text_delta","text":"ok","extra":{"a":1}}"""))
    }
}
