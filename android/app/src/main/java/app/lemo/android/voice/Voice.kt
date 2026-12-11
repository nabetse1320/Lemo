package app.lemo.android.voice

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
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
        val onError: (String) -> Unit,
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
            firstResult(results)?.let { callbacks?.onResult(it) }
            callbacks?.onEnd()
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
            callbacks?.onError(message)
            callbacks?.onEnd()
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

/** Lectura en voz alta de las respuestas con TextToSpeech (es-CO, o es si falta). */
class Speaker(context: Context) {
    private var tts: TextToSpeech? = null
    private var ready = false
    private var pending: String? = null

    init {
        tts = TextToSpeech(context.applicationContext) { status ->
            val engine = tts ?: return@TextToSpeech
            if (status != TextToSpeech.SUCCESS) return@TextToSpeech
            val locale = listOf(Locale.forLanguageTag("es-CO"), Locale.forLanguageTag("es"))
                .firstOrNull { engine.isLanguageAvailable(it) >= TextToSpeech.LANG_AVAILABLE }
            if (locale != null) engine.language = locale
            ready = true
            pending?.let { speak(it) }
            pending = null
        }
    }

    fun speak(text: String) {
        val clean = text
            .replace(Regex("`+"), "")
            .replace("**", "")
            .replace(Regex("\\[([^\\]]+)]\\([^)]*\\)"), "$1")
            .trim()
        if (clean.isEmpty()) return
        if (!ready) {
            pending = clean
            return
        }
        tts?.speak(clean, TextToSpeech.QUEUE_FLUSH, null, "lemo-reply")
    }

    fun stop() {
        pending = null
        tts?.stop()
    }

    fun shutdown() {
        tts?.shutdown()
        tts = null
    }
}
