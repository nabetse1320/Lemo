package app.lemo.android.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CallControllerTest {

    /** Móvil y portátil de mentira. Comprueba que nunca haya dos dueños del micrófono. */
    private class World(var bargeIn: Boolean = true) {
        var state = ChatUi(sessionId = "s")
        var waiting = false
        val sent = mutableListOf<String>()
        val notes = mutableListOf<String>()
        var recognizing = false
        var listens = 0
        private var onResult: (String) -> Unit = {}
        private var onSilence: () -> Unit = {}
        private var onError: (String, Int) -> Unit = { _, _ -> }
        var gate: Boolean? = null
        var gateWorks = true
        private var onVoice: () -> Unit = {}
        val spoken = mutableListOf<String>()
        val queue = mutableListOf<String>()
        var ended = 0
        private val timers = mutableListOf<Pair<Long, () -> Unit>>()
        lateinit var call: CallController

        init {
            call = CallController(
                host = object : CallHost {
                    override val chat get() = state
                    override fun waitingUser() = waiting
                    override fun send(text: String) {
                        sent.add(text)
                        // Como submit(): queda enviándose y Lemo, ocupado.
                        state = state.copy(sending = true, busy = true)
                        call.tick()
                    }
                    override fun note(text: String) { notes.add(text) }
                },
                ears = object : CallEars {
                    override fun listen(onPartial: (String) -> Unit, onResult: (String) -> Unit, onSilence: () -> Unit, onError: (String, Int) -> Unit) {
                        assertEquals("el detector sigue abierto", null, gate)
                        assertFalse(recognizing)
                        recognizing = true
                        listens++
                        this@World.onResult = onResult
                        this@World.onSilence = onSilence
                        this@World.onError = onError
                    }
                    override fun release() { recognizing = false }
                },
                mouth = object : CallMouth {
                    override val speaking get() = queue.isNotEmpty()
                    override fun speak(text: String) {
                        spoken.add(text)
                        queue.add(text)
                        call.tick()
                    }
                    override fun stop(): List<String> {
                        val left = queue.toList()
                        queue.clear()
                        if (left.isNotEmpty()) call.tick()
                        return left
                    }
                },
                gate = object : CallGate {
                    override fun start(speaking: Boolean, onVoice: () -> Unit): Boolean {
                        assertFalse("el reconocedor sigue abierto", recognizing)
                        if (!gateWorks) return false
                        gate = speaking
                        this@World.onVoice = onVoice
                        return true
                    }
                    override fun stop() { gate = null }
                },
                later = { ms, block ->
                    val timer = ms to block
                    timers.add(timer)
                    val cancel: () -> Unit = { timers.remove(timer) }
                    cancel
                },
                bargeInWanted = { bargeIn },
                onEnd = { ended++ },
            )
        }

        /** Pasa el tiempo: vence todo lo pendiente. */
        fun elapse() {
            while (timers.isNotEmpty()) timers.removeAt(0).second()
        }
        fun change(next: ChatUi.() -> ChatUi) {
            state = state.next()
            call.tick()
        }
        /** El portátil confirma el envío. */
        fun sentOk() = change { copy(sending = false) }
        fun done(reply: String? = null) {
            state = state.copy(sending = false, busy = false)
            if (reply != null) call.reply(reply, done = true)
            call.tick()
        }
        fun finishSpeaking() {
            queue.clear()
            call.tick()
        }
        fun voice() {
            elapse()
            assertTrue("no hay detector", gate != null)
            onVoice()
        }
        fun hear(text: String) = onResult(text)
        fun silence() = onSilence()
        fun error(code: Int) = onError("falló", code)
    }

    private fun started(bargeIn: Boolean = true) = World(bargeIn).also { it.call.start() }

    @Test
    fun listens_sends_speaks_andListensAgain() {
        val w = started()
        assertTrue(w.recognizing)
        w.hear("hola")
        assertEquals(listOf("hola"), w.sent)
        assertFalse(w.recognizing)
        w.sentOk()
        w.done("buenas")
        assertEquals(listOf("buenas"), w.spoken)
        assertEquals("Hablando…", w.call.ui.value.status)
        w.finishSpeaking()
        assertTrue(w.recognizing)
        assertEquals("Te escucho…", w.call.ui.value.status)
    }

    @Test
    fun whileThinking_onlyTheDetectorListens_andWhatIsSaidIsInterjected() {
        val w = started()
        w.hear("busca el informe")
        w.sentOk()
        w.elapse()
        assertEquals(false, w.gate)
        assertFalse(w.recognizing)
        val before = w.listens
        repeat(20) { w.call.tick() }
        assertEquals("sin reinicios del reconocedor", before, w.listens)
        w.voice()
        assertTrue(w.recognizing)
        assertEquals("Te escucho…", w.call.ui.value.status)
        w.hear("el de marzo")
        assertEquals(listOf("busca el informe", "el de marzo"), w.sent)
        w.sentOk()
        w.elapse()
        assertEquals(false, w.gate)
    }

    @Test
    fun replyWhileTheUserTalks_isReadAfterwards() {
        val w = started()
        w.hear("uno")
        w.sentOk()
        w.voice()
        w.done("la respuesta")
        assertEquals(emptyList<String>(), w.spoken)
        assertTrue(w.recognizing)
        w.hear("dos")
        assertEquals(listOf("uno", "dos"), w.sent)
        assertEquals(listOf("la respuesta"), w.spoken)
    }

    @Test
    fun saidWhileStillSending_waitsItsTurn() {
        val w = started()
        w.hear("uno")
        w.voice()
        w.hear("dos")
        assertEquals(listOf("uno"), w.sent)
        w.sentOk()
        assertEquals(listOf("uno", "dos"), w.sent)
    }

    @Test
    fun oldHost_holdsItUntilLemoFinishes() {
        val w = started()
        w.hear("uno")
        w.sentOk()
        w.voice()
        w.hear("dos")
        // 409: no admite mensajes mientras trabaja.
        w.call.rejected("dos")
        w.change { copy(sending = false, busy = true) }
        w.elapse()
        assertEquals(null, w.gate)
        assertEquals(2, w.sent.size)
        w.done()
        assertEquals(listOf("uno", "dos", "dos"), w.sent)
        // En el turno siguiente vuelve a escuchar (el portátil puede haberse actualizado).
        w.sentOk()
        w.elapse()
        assertEquals(false, w.gate)
    }

    @Test
    fun bargeIn_shutsUp_andListens() {
        val w = started()
        w.hear("cuenta algo")
        w.sentOk()
        w.done("había una vez")
        w.elapse()
        assertEquals(true, w.gate)
        w.voice()
        assertTrue(w.queue.isEmpty())
        assertTrue(w.recognizing)
        w.hear("para, otra cosa")
        assertEquals("para, otra cosa", w.sent.last())
        assertEquals("lo cortado no se repite", listOf("había una vez"), w.spoken)
    }

    @Test
    fun falseBargeIn_saysItAgain_andGivesUpAfterTwo() {
        val w = started()
        w.hear("cuenta algo")
        w.sentOk()
        w.done("había una vez")
        repeat(2) {
            w.voice()
            w.silence()
            assertEquals(listOf("había una vez"), w.queue)
        }
        w.elapse()
        assertEquals("ya no se intenta", null, w.gate)
        assertFalse(w.recognizing)
        assertTrue(w.call.ui.value.active)
    }

    @Test
    fun bargeInOff_neverOpensTheMicrophoneWhileSpeaking() {
        val w = started(bargeIn = false)
        w.hear("hola")
        w.sentOk()
        w.done("buenas")
        w.elapse()
        assertEquals(null, w.gate)
        assertFalse(w.recognizing)
        w.call.interrupt()
        assertTrue(w.queue.isEmpty())
        assertTrue(w.recognizing)
    }

    @Test
    fun switchingBargeInOff_releasesTheDetectorAtOnce() {
        val w = started()
        w.hear("hola")
        w.sentOk()
        w.done("buenas")
        w.elapse()
        assertEquals(true, w.gate)
        w.bargeIn = false
        w.call.voiceInterruptChanged()
        assertEquals(null, w.gate)
        assertFalse(w.call.ui.value.voiceInterrupt)
    }

    @Test
    fun falseAlarmsWhileThinking_coolDown_andStop() {
        val w = started()
        w.hear("tarea larga")
        w.sentOk()
        repeat(3) {
            w.voice()
            w.silence()
            assertEquals("enfriando", null, w.gate)
            w.elapse()
        }
        assertEquals(null, w.gate)
        w.done()
        assertTrue("y al terminar vuelve a escuchar", w.recognizing)
    }

    @Test
    fun manualInterrupt_whileStillWorking_silencesTheRest() {
        val w = started()
        w.hear("hola")
        w.sentOk()
        w.call.reply("primera parte", done = false)
        w.call.interrupt()
        w.call.reply("el resto", done = true)
        assertEquals(listOf("primera parte"), w.spoken)
    }

    @Test
    fun silences_hangUp_butDetectorFalseAlarmsDoNotCount() {
        val w = started()
        repeat(CallController.CALL_MAX_EMPTY - 1) { w.silence() }
        assertTrue(w.call.ui.value.active)
        w.silence()
        assertFalse(w.call.ui.value.active)
        assertEquals(listOf(CallController.CALL_INACTIVE), w.notes)
        assertFalse(w.recognizing)
        assertEquals(1, w.ended)
    }

    @Test
    fun hangingUp_releasesEverything_andIgnoresLateNews() {
        val w = started()
        w.hear("hola")
        w.sentOk()
        w.elapse()
        w.call.hangUp()
        assertEquals(null, w.gate)
        assertFalse(w.recognizing)
        w.hear("tarde")
        w.elapse()
        w.call.reply("tarde", done = true)
        assertEquals(listOf("hola"), w.sent)
        assertEquals(emptyList<String>(), w.spoken)
        assertEquals(null, w.gate)
        assertEquals(1, w.ended)

        // Con el detector aún sin abrir, colgar anula la apertura.
        val v = started()
        v.hear("hola")
        v.sentOk()
        v.call.hangUp()
        v.elapse()
        assertEquals(null, v.gate)
    }

    @Test
    fun endCall_hangsUpAfterTheGoodbye() {
        val w = started()
        w.hear("adiós")
        w.sentOk()
        w.call.requestEnd()
        w.done("hasta luego")
        assertTrue(w.call.ui.value.active)
        w.finishSpeaking()
        assertFalse(w.call.ui.value.active)
        assertEquals(listOf(CallController.CALL_ENDED_BY_LEMO), w.notes)
    }

    @Test
    fun permissionRevoked_hangsUp_andOtherErrorsRetryWithAPause() {
        val w = started()
        w.error(9) // ERROR_INSUFFICIENT_PERMISSIONS
        assertFalse(w.call.ui.value.active)

        val v = started()
        v.error(8) // ERROR_RECOGNIZER_BUSY
        assertFalse(v.recognizing)
        v.call.tick()
        assertFalse("no antes de la pausa", v.recognizing)
        v.elapse()
        assertTrue(v.recognizing)
        repeat(CallController.CALL_MAX_RETRIES) {
            v.error(8)
            v.elapse()
        }
        assertFalse(v.call.ui.value.active)
    }

    @Test
    fun waitingForTheUser_closesTheMicrophone() {
        val w = started()
        w.waiting = true
        w.call.tick()
        assertFalse(w.recognizing)
        assertEquals("Esperando tu respuesta…", w.call.ui.value.status)
        w.waiting = false
        w.call.tick()
        assertTrue(w.recognizing)
    }

    @Test
    fun phoneWithoutDetector_stillWorks() {
        val w = World().apply { gateWorks = false }
        w.call.start()
        w.hear("hola")
        w.sentOk()
        w.elapse()
        w.done("buenas")
        w.elapse()
        w.finishSpeaking()
        assertTrue(w.recognizing)
    }
}
