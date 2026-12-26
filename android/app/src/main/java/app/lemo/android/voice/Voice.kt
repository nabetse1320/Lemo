package app.lemo.android.voice

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.MutableStateFlow
import android.speech.tts.UtteranceProgressListener
import java.util.Locale

/**
 * Dictado con SpeechRecognizer. Prueba es-CO y, si el dispositivo no tiene ese idioma, es.
 * Todas las llamadas deben hacerse desde el hilo principal.
 */
class SpeechInput(private val context: Context) {

    class Callbacks(
        val onPartial: (String) -> Unit,
        val onResult: (String) -> Unit,
        val onEnd: () -> Unit,
        /** code: el de SpeechRecognizer (ERROR_NO_MATCH y ERROR_SPEECH_TIMEOUT = no se oyó nada). */
        val onError: (message: String, code: Int) -> Unit,
    )

    private var recognizer: SpeechRecognizer? = null
    private var callbacks: Callbacks? = null
    private var languageIndex = 0

    fun isAvailable(): Boolean = SpeechRecognizer.isRecognitionAvailable(context)

    fun start(callbacks: Callbacks) {
        release()
        this.callbacks = callbacks
        languageIndex = 0
        listen()
    }

    /** Termina y entrega lo reconocido hasta ahora (llega por onResult). */
    fun stop() {
        recognizer?.stopListening()
    }

    /** Libera el reconocedor. */
    fun release() {
        recognizer?.destroy()
        recognizer = null
        callbacks = null
    }

    private fun listen() {
        val sr = recognizer ?: SpeechRecognizer.createSpeechRecognizer(context).also {
            it.setRecognitionListener(listener)
            recognizer = it
        }
        sr.startListening(
            Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, LANGUAGES[languageIndex])
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName),
        )
    }

    private val listener = object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) = Unit
        override fun onBeginningOfSpeech() = Unit
        override fun onRmsChanged(rmsdB: Float) = Unit
        override fun onBufferReceived(buffer: ByteArray?) = Unit
        override fun onEndOfSpeech() = Unit
        override fun onEvent(eventType: Int, params: Bundle?) = Unit

        override fun onPartialResults(partialResults: Bundle?) {
            firstResult(partialResults)?.let { callbacks?.onPartial(it) }
        }

        override fun onResults(results: Bundle?) {
            // Los de esta escucha: quien recibe el resultado puede empezar otra enseguida.
            val current = callbacks
            firstResult(results)?.let { current?.onResult(it) }
            current?.onEnd()
        }

        override fun onError(error: Int) {
            // Idioma no disponible en este móvil: reintenta con el siguiente.
            if (error in LANGUAGE_ERRORS && languageIndex < LANGUAGES.lastIndex) {
                languageIndex++
                listen()
                return
            }
            val message = when (error) {
                SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT ->
                    "No te he entendido. Inténtalo de nuevo."
                SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Falta permiso para usar el micrófono."
                SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT ->
                    "El reconocimiento de voz necesita conexión."
                else -> "No se pudo usar el micrófono."
            }
            val current = callbacks
            current?.onError(message, error)
            current?.onEnd()
        }
    }

    private fun firstResult(bundle: Bundle?): String? =
        bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim()?.takeIf { it.isNotEmpty() }

    private companion object {
        val LANGUAGES = listOf("es-CO", "es")

        /** SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED (12) y ERROR_LANGUAGE_UNAVAILABLE (13). */
        val LANGUAGE_ERRORS = setOf(12, 13)
    }
}

/** Lo que está leyendo Lemo: speaking = suena algo; queued = mensajes que esperan después. */
data class SpeakState(val speaking: Boolean = false, val queued: Int = 0)

/**
 * Lectura en voz alta de las respuestas con TextToSpeech (es-CO, o es si falta). Cada mensaje espera
 * a que termine el anterior; [skip] pasa al siguiente y [stop] calla todo.
 */
class Speaker(context: Context) {
    private var tts: TextToSpeech? = null
    private var ready = false
    private val queue = ArrayDeque<String>()
    private var current: String? = null
    private var seq = 0
    private val _state = MutableStateFlow(SpeakState())
    val state: StateFlow<SpeakState> = _state.asStateFlow()

    init {
        tts = TextToSpeech(context.applicationContext) { status ->
            val engine = tts ?: return@TextToSpeech
            if (status != TextToSpeech.SUCCESS) return@TextToSpeech
            val locale = listOf(Locale.forLanguageTag("es-CO"), Locale.forLanguageTag("es"))
                .firstOrNull { engine.isLanguageAvailable(it) >= TextToSpeech.LANG_AVAILABLE }
            if (locale != null) engine.language = locale
            engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) = Unit
                override fun onDone(utteranceId: String?) = finished(utteranceId)
                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) = finished(utteranceId)
                override fun onError(utteranceId: String?, errorCode: Int) = finished(utteranceId)
            })
            synchronized(this) { ready = true }
            playNext()
        }
    }

    /** Lee el texto cuando termine lo que esté sonando. */
    fun speak(text: String) {
        val clean = text
            .replace(Regex("`+"), "")
            .replace("**", "")
            .replace(Regex("\\[([^\\]]+)]\\([^)]*\\)"), "$1")
            .trim()
        if (clean.isEmpty()) return
        synchronized(this) { queue.addLast(clean) }
        if (current == null) playNext() else publish()
    }

    /** Deja el mensaje que suena y pasa al siguiente (si no hay más, calla). */
    fun skip() {
        synchronized(this) {
            if (current == null) return
            current = null
            seq += 1
        }
        tts?.stop()
        playNext()
    }

    /** Calla y olvida lo que esperaba; devuelve lo que quedaba (entero el mensaje que sonaba). */
    fun stop(): List<String> {
        val pending = synchronized(this) {
            val left = listOfNotNull(current) + queue
            queue.clear()
            current = null
            seq += 1
            left
        }
        tts?.stop()
        publish()
        return pending
    }

    fun shutdown() {
        stop()
        tts?.shutdown()
        tts = null
    }

    private fun finished(utteranceId: String?) {
        synchronized(this) {
            if (utteranceId != "lemo-$seq") return
            current = null
        }
        playNext()
    }

    private fun playNext() {
        val next: Pair<String, String>? = synchronized(this) {
            if (!ready || current != null) null
            else queue.removeFirstOrNull()?.let { text ->
                seq += 1
                current = text
                text to "lemo-$seq"
            }
        }
        publish()
        val (text, id) = next ?: return
        tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, id)
    }

    private fun publish() {
        _state.value = synchronized(this) { SpeakState(current != null, queue.size) }
    }
}
