package app.lemo.android.notify

import app.lemo.android.data.LiveEvent
import app.lemo.android.protocol.AgentEvent
import app.lemo.android.protocol.SessionTurn
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PendingRepliesTest {
    private val now = 1_000_000L

    private fun done(session: String, at: Long = now + 1_000) = LiveEvent(session, AgentEvent.MessageDone("listo"), at)

    private fun PendingReplies.sent(session: String, clientId: String = "1", queued: Boolean = false) =
        complete(begin(session, clientId, now), session, queued)

    @Test
    fun finishes_onlyWhatThisPhoneSent_andOnlyOnce() {
        val pending = PendingReplies()
        assertNull(pending.sent("a"))
        // Una tarea programada u otra conversación no está pendiente.
        assertFalse(pending.finish(done("tarea")))
        assertTrue(pending.finish(done("a")))
        // Reenvío del mismo final (o el message_done que sigue a un error): no se repite.
        assertFalse(pending.finish(done("a")))
    }

    @Test
    fun survivesRestart() {
        var disk = ""
        PendingReplies(save = { disk = it }).sent("a")
        val restored = PendingReplies(disk) { disk = it }
        assertEquals(now, restored.snapshot()["a"]?.sentAt)
        assertTrue(restored.finish(done("a")))
        assertTrue(PendingReplies(disk).snapshot().isEmpty())
    }

    @Test
    fun brokenStorage_startsEmpty() {
        assertTrue(PendingReplies("no es json").snapshot().isEmpty())
    }

    @Test
    fun oldReplayedEnd_doesNotFinishANewRequest() {
        val pending = PendingReplies()
        pending.sent("a")
        assertFalse(pending.finish(done("a", at = now - CLOCK_SLACK_MS - 1)))
        assertTrue(pending.finish(done("a", at = now - CLOCK_SLACK_MS)))
    }

    @Test
    fun pushedEnd_finishesEvenIfTheAppMissedTheRead_andOnlyOnce() {
        val pending = PendingReplies()
        pending.sent("a", "1")
        pending.sent("a", "2", queued = true)
        // Un aviso atrasado de una petición anterior no cuenta.
        assertFalse(pending.finishPushed(done("a", at = now - CLOCK_SLACK_MS - 1)))
        assertTrue(pending.waitsForQueue("a"))
        assertTrue(pending.finishPushed(done("a")))
        // El mismo final por la conexión en vivo, o repetido.
        assertFalse(pending.finish(done("a")))
        assertFalse(pending.finishPushed(done("a")))
        // Lo que no pidió este móvil no se avisa.
        assertFalse(pending.finishPushed(done("b")))
    }

    @Test
    fun queuedMessage_waitsUntilLemoReadsIt() {
        val pending = PendingReplies()
        pending.sent("a", "1")
        pending.sent("a", "2", queued = true)
        // Termina el turno anterior, pero el mensaje en cola todavía no se ha atendido.
        assertFalse(pending.finish(done("a")))
        pending.read("a", listOf("2"))
        assertTrue(pending.finish(done("a")))
    }

    @Test
    fun queuedReadMissedDuringRestart_isLeftForTheHostToConfirm() {
        var disk = ""
        val before = PendingReplies(save = { disk = it })
        before.sent("a", "1")
        assertFalse(before.waitsForQueue("a"))
        before.sent("a", "2", queued = true)
        // La app se cierra y Lemo lee el mensaje sin que el móvil se entere: el final solo no basta.
        val restored = PendingReplies(disk) { disk = it }
        assertFalse(restored.finish(done("a")))
        assertTrue(restored.waitsForQueue("a"))
        // El portátil confirma que ya no trabaja en ella: se avisa una vez y no queda nada.
        assertTrue(restored.claim("a", restored.snapshot().getValue("a")))
        assertFalse(restored.waitsForQueue("a"))
        assertTrue(PendingReplies(disk).snapshot().isEmpty())
    }

    @Test
    fun newTurn_forgetsStaleQueuedIds() {
        val pending = PendingReplies()
        pending.sent("a", "1", queued = true)
        // El portátil ya estaba libre: lo que figuraba en cola se perdió por el camino.
        pending.sent("a", "2")
        assertTrue(pending.finish(done("a")))
    }

    @Test
    fun endBeforeTheSendResponse_isHandedBack() {
        val pending = PendingReplies()
        val ticket = pending.begin(null, "1", now)
        val early = done("nueva")
        assertFalse(pending.finish(early))
        assertEquals(early, pending.complete(ticket, "nueva", queued = false))
        assertTrue(pending.finish(early))
    }

    @Test
    fun endOfAnotherConversation_isNotHandedBack() {
        val pending = PendingReplies()
        val ticket = pending.begin(null, "1", now)
        pending.finish(done("otra"))
        assertNull(pending.complete(ticket, "nueva", queued = false))
    }

    @Test
    fun queued_endOfPreviousTurnDuringSend_isIgnored() {
        val pending = PendingReplies()
        val ticket = pending.begin("a", "1", now)
        pending.finish(done("a"))
        assertNull(pending.complete(ticket, "a", queued = true))
        assertEquals(listOf("1"), pending.snapshot()["a"]?.queued)
    }

    @Test
    fun queued_readAndEndedDuringSend_isHandedBack() {
        val pending = PendingReplies()
        val ticket = pending.begin("a", "1", now)
        pending.read("a", listOf("1"))
        pending.finish(done("a"))
        assertNotNull(pending.complete(ticket, "a", queued = true))
        assertTrue(pending.finish(done("a")))
    }

    @Test
    fun failedSend_leavesNothing_butKeepsThePreviousRequest() {
        val pending = PendingReplies()
        pending.abort(pending.begin("a", "1", now))
        assertTrue(pending.snapshot().isEmpty())
        pending.sent("a", "1")
        pending.abort(pending.begin("a", "2", now))
        assertTrue(pending.finish(done("a")))
    }

    @Test
    fun forgetAndClear_alsoCancelSendsInFlight() {
        val pending = PendingReplies()
        val stopped = pending.begin("a", "1", now)
        pending.forget("a")
        assertNull(pending.complete(stopped, "a", queued = false))
        val unpaired = pending.begin(null, "2", now)
        pending.sent("b")
        pending.clear()
        assertNull(pending.complete(unpaired, "c", queued = false))
        assertTrue(pending.snapshot().isEmpty())
    }

    @Test
    fun restore_afterAFailedStop() {
        val pending = PendingReplies()
        pending.sent("a")
        val entry = pending.forget("a")!!
        pending.restore("a", entry)
        assertTrue(pending.finish(done("a")))
    }

    @Test
    fun claim_failsIfItChangedOrSomethingIsBeingSent() {
        val pending = PendingReplies()
        pending.sent("a")
        val entry = pending.snapshot().getValue("a")
        val ticket = pending.begin("a", "2", now + 5)
        assertFalse(pending.claim("a", entry))
        pending.complete(ticket, "a", queued = false)
        assertFalse(pending.claim("a", entry))
        assertTrue(pending.claim("a", pending.snapshot().getValue("a")))
        assertFalse(pending.finish(done("a")))
    }

    @Test
    fun capacity_dropsTheOldest() {
        val pending = PendingReplies(capacity = 2)
        listOf("a", "b", "c").forEach { pending.sent(it) }
        assertEquals(setOf("b", "c"), pending.snapshot().keys)
    }

    @Test
    fun outcome_readsTheReplyFromTheHistory() {
        val turns = listOf(SessionTurn("user", "haz algo", now), SessionTurn("assistant", "hecho", now + 500))
        assertEquals(ReplyOutcome("hecho", now + 500), replyOutcome(turns, now))
    }

    @Test
    fun outcome_withoutReplyToThatRequest_isUnknown() {
        val old = SessionTurn("assistant", "de antes", now - CLOCK_SLACK_MS - 1)
        assertNull(replyOutcome(listOf(old), now).text)
        assertNull(replyOutcome(listOf(old, SessionTurn("user", "haz algo", now)), now).text)
        assertNull(replyOutcome(emptyList(), now).text)
    }
}
