package app.lemo.android.ui

import android.speech.SpeechRecognizer
import app.lemo.android.voice.CallMoment
import app.lemo.android.voice.Mic
import app.lemo.android.voice.micFor
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

// La llamada de voz (como src/renderer/call.ts del escritorio): quién habla, quién escucha y qué se
// envía. Todo lo de Android entra por las interfaces, así que se prueba en la JVM. Hilo principal.

/** El reconocedor de voz. */
interface CallEars {
    fun listen(onPartial: (String) -> Unit, onResult: (String) -> Unit, onSilence: () -> Unit, onError: (String, Int) -> Unit)
    fun release()
}

/** La voz de Lemo. */
interface CallMouth {
    /** Suena algo o queda por sonar. */
    val speaking: Boolean
    fun speak(text: String)
    /** Calla y devuelve lo que quedaba por decir (entero el mensaje que sonaba). */
    fun stop(): List<String>
}

/** El detector de voz, que escucha sin reconocer. */
interface CallGate {
    /** false si este móvil no deja abrirlo. `speaking`: está sonando la voz de Lemo. */
    fun start(speaking: Boolean, onVoice: () -> Unit): Boolean
    fun stop()
}

/** El chat en el que ocurre la llamada. */
interface CallHost {
    val chat: ChatUi
    /** Lemo espera un permiso o un formulario. */
    fun waitingUser(): Boolean
    fun send(text: String)
    fun note(text: String)
}

class CallController(
    private val host: CallHost,
    private val ears: CallEars,
    private val mouth: CallMouth,
    private val gate: CallGate,
    /** Ejecuta `block` pasados `ms`; devuelve cómo anularlo. */
    private val later: (ms: Long, block: () -> Unit) -> () -> Unit,
    /** Si se permite cortar a Lemo hablando (preferencia del usuario o lo que aconseje el móvil). */
    private val bargeInWanted: () -> Boolean,
    /** La llamada acabó, la cortara quien la cortara. */
    private val onEnd: () -> Unit = {},
) {
    private val _ui = MutableStateFlow(CallUi())
    val ui: StateFlow<CallUi> = _ui.asStateFlow()
    val active: Boolean get() = _ui.value.active

    private var mic = Mic.OFF
    /** Escucha en curso; cambia al cancelarla o colgar, para ignorar sus avisos tardíos. */
    private var listenId = 0
    /** El detector oyó voz: se está captando lo que dice. */
    private var userTalking = false
    /** …y fue cortando a Lemo. */
    private var bargedIn = false
    private var interrupted: List<String> = emptyList()
    /** Respuestas llegadas mientras el usuario hablaba: se leen después. */
    private val held = mutableListOf<String>()
    /** Dicho y aún sin poder enviarse. */
    private var unsent: String? = null
    private var empty = 0
    private var retries = 0
    /** Lemo usó end_call: se cuelga en cuanto termine de leer la despedida. */
    private var endRequested = false
    /** «Interrumpir» mientras seguía trabajando: lo que falte de esa respuesta no se lee. */
    private var silenced = false
    /** false hasta acabar el turno si el portátil no admitió un mensaje mientras trabajaba (uno anterior). */
    private var canInterject = true
    /** Cortes en falso: a los pocos se deja de intentar. */
    private var bargeMisses = 0
    private var thinkingMisses = 0
    private var cancelGate: (() -> Unit)? = null
    private var cancelCooling: (() -> Unit)? = null
    private var cancelRetry: (() -> Unit)? = null
    private var ticking = false
    private var again = false

    fun start() {
        if (active) return
        mouth.stop()
        reset()
        empty = 0
        retries = 0
        endRequested = false
        silenced = false
        canInterject = true
        bargeMisses = 0
        thinkingMisses = 0
        _ui.value = CallUi(active = true, status = "…", voiceInterrupt = bargeInWanted())
        tick()
    }

    /** Cuelga y suelta el micrófono. message: la nota que queda en el chat (null = ninguna). */
    fun hangUp(message: String? = CALL_ENDED) {
        if (!active) return
        _ui.value = CallUi()
        apply(Mic.OFF)
        reset()
        mouth.stop()
        onEnd()
        if (message != null) host.note(message)
    }

    private fun reset() {
        listenId++
        mic = Mic.OFF
        userTalking = false
        bargedIn = false
        interrupted = emptyList()
        held.clear()
        unsent = null
        cancelGate?.invoke()
        cancelCooling?.invoke()
        cancelRetry?.invoke()
        cancelGate = null
        cancelCooling = null
        cancelRetry = null
    }

    /** «Interrumpir»: calla a Lemo y vuelve a escuchar. */
    fun interrupt() {
        if (!active) return
        if (host.chat.busy) silenced = true
        held.clear()
        mouth.stop()
        tick()
    }

    /** El interruptor de la barra: cortar a Lemo con la voz. */
    fun voiceInterruptChanged() {
        if (!active) return
        bargeMisses = 0
        _ui.update { it.copy(voiceInterrupt = bargeInWanted()) }
        tick()
    }

    fun requestEnd() {
        if (active) endRequested = true
    }

    /** Un mensaje de Lemo para leer. done = false: sigue trabajando. */
    fun reply(text: String, done: Boolean) {
        if (!active) return
        if (!silenced) say(text)
        if (done) silenced = false
    }

    /** Lee `text`, o lo guarda si ahora está hablando el usuario. */
    fun say(text: String) {
        if (!active || text.isBlank()) return
        if (userTalking) held.add(text) else mouth.speak(text)
    }

    /** El portátil no admitió el mensaje por estar ocupado: se envía cuando termine. */
    fun rejected(text: String) {
        if (!active) return
        canInterject = false
        unsent = join(unsent, text)
    }

    /** Decide qué toca: hablar, esperar o escuchar. Se llama ante cualquier cambio. */
    fun tick() {
        // Callar o enviar provocan otro aviso en el acto: se atiende al terminar este.
        if (ticking) {
            again = true
            return
        }
        ticking = true
        try {
            do {
                again = false
                step()
            } while (again)
        } finally {
            ticking = false
        }
    }

    private fun step() {
        if (!active) return
        val chat = host.chat
        val speaking = mouth.speaking
        val thinking = chat.busy || chat.sending
        val waiting = host.waitingUser()
        if (!thinking) {
            thinkingMisses = 0
            canInterject = true
        }
        unsent?.let { text ->
            if (canSend(chat)) {
                unsent = null
                host.send(text)
                again = true
                return
            }
        }
        if (!speaking && !thinking && !userTalking && unsent == null && endRequested) {
            hangUp(CALL_ENDED_BY_LEMO)
            return
        }
        apply(
            micFor(
                CallMoment(
                    speaking = speaking,
                    thinking = thinking,
                    waitingUser = waiting,
                    userTalking = userTalking,
                    bargeIn = bargeInWanted() && bargeMisses < MAX_BARGE_MISSES,
                    interject = canInterject && chat.sessionId != null && cancelCooling == null &&
                        thinkingMisses < MAX_THINKING_MISSES && !endRequested,
                ),
            ),
        )
        if (!active) return
        val status = when {
            userTalking -> "Te escucho…"
            speaking -> "Hablando…"
            waiting -> "Esperando tu respuesta…"
            thinking -> "Pensando…"
            mic == Mic.RECOGNIZER -> "Te escucho…"
            else -> "…"
        }
        _ui.update { it.copy(status = status, speaking = speaking, heard = if (mic == Mic.RECOGNIZER) it.heard else "") }
    }

    private fun canSend(chat: ChatUi): Boolean =
        !chat.sending && (!chat.busy || (canInterject && chat.sessionId != null))

    /** Cambia de dueño el micrófono: primero se suelta, después se toma. */
    private fun apply(want: Mic) {
        if (want == mic) return
        val releasingRecognizer = mic == Mic.RECOGNIZER
        when (mic) {
            Mic.RECOGNIZER -> {
                listenId++
                ears.release()
            }
            Mic.GATE_SPEAKING, Mic.GATE_THINKING -> {
                cancelGate?.invoke()
                cancelGate = null
                gate.stop()
            }
            Mic.OFF -> Unit
        }
        mic = want
        when (want) {
            // Esperando para reintentar tras un fallo: aún no.
            Mic.RECOGNIZER -> if (cancelRetry == null) listen() else mic = Mic.OFF
            Mic.GATE_SPEAKING, Mic.GATE_THINKING -> {
                val speaking = want == Mic.GATE_SPEAKING
                // El reconocedor tarda un poco en soltar el micrófono.
                cancelGate = later(if (releasingRecognizer) RELEASE_MS else SETTLE_MS) {
                    cancelGate = null
                    if (active && mic == want && !gate.start(speaking) { voiceDetected(want) }) mic = Mic.OFF
                }
            }
            Mic.OFF -> Unit
        }
    }

    private fun voiceDetected(from: Mic) {
        if (!active || mic != from) return
        userTalking = true
        bargedIn = from == Mic.GATE_SPEAKING
        // Se suelta el detector antes de que el reconocedor pida el micrófono.
        gate.stop()
        mic = Mic.OFF
        interrupted = if (bargedIn) mouth.stop() else emptyList()
        tick()
    }

    private fun listen() {
        val id = ++listenId
        fun current() = active && id == listenId
        fun over(): Boolean {
            if (!current()) return false
            listenId++
            ears.release()
            mic = Mic.OFF
            return true
        }
        _ui.update { it.copy(heard = "") }
        ears.listen(
            onPartial = { text -> if (current()) _ui.update { it.copy(heard = text) } },
            onResult = { text -> if (over()) heard(text) },
            onSilence = { if (over()) nothingHeard() },
            onError = { message, code -> if (over()) failed(message, code) },
        )
    }

    private fun heard(text: String) {
        retries = 0
        if (text.isBlank()) return nothingHeard()
        val cut = userTalking && bargedIn
        userTalking = false
        interrupted = emptyList()
        empty = 0
        silenced = false
        bargeMisses = 0
        thinkingMisses = 0
        _ui.update { it.copy(heard = "") }
        // Lo que llegó mientras hablaba se lee, salvo que estuviera cortando a Lemo.
        val pending = if (cut) emptyList() else held.toList()
        held.clear()
        val message = join(unsent, text.trim())
        unsent = null
        if (canSend(host.chat)) host.send(message) else unsent = message
        // Después de enviar: un envío que abre turno calla lo que estuviera sonando.
        pending.forEach(mouth::speak)
        tick()
    }

    private fun nothingHeard() {
        retries = 0
        if (userTalking) {
            // El detector se equivocó (o no se entendió): no cuenta como inactividad.
            userTalking = false
            val resume = if (bargedIn) interrupted else emptyList()
            if (bargedIn) {
                bargeMisses++
            } else {
                thinkingMisses++
                cancelCooling = later(COOL_MS * thinkingMisses) {
                    cancelCooling = null
                    tick()
                }
            }
            interrupted = emptyList()
            val pending = resume + held
            held.clear()
            pending.forEach(mouth::speak)
        } else if (++empty >= CALL_MAX_EMPTY) {
            hangUp(CALL_INACTIVE)
            return
        }
        tick()
    }

    private fun failed(message: String, code: Int) {
        when {
            code == SpeechRecognizer.ERROR_NO_MATCH || code == SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> nothingHeard()
            code == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> hangUp(message)
            userTalking -> nothingHeard()
            // Reconocedor ocupado o cerrándose, servicio desconectado, red…: se reintenta en un momento.
            ++retries > CALL_MAX_RETRIES -> hangUp(message)
            else -> {
                cancelRetry = later(CALL_RETRY_MS * retries) {
                    cancelRetry = null
                    tick()
                }
                tick()
            }
        }
    }

    private fun join(first: String?, second: String) = if (first == null) second else "$first $second"

    companion object {
        const val CALL_MAX_EMPTY = 8
        const val CALL_MAX_RETRIES = 4
        const val CALL_RETRY_MS = 500L
        const val MAX_BARGE_MISSES = 2
        const val MAX_THINKING_MISSES = 3
        const val COOL_MS = 3_000L
        const val SETTLE_MS = 100L
        const val RELEASE_MS = 350L
        const val CALL_ENDED = "Llamada terminada."
        const val CALL_ENDED_BY_LEMO = "Lemo colgó la llamada."
        const val CALL_INACTIVE = "Llamada terminada por inactividad."
    }
}
