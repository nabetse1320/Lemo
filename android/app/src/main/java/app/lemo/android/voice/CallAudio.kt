package app.lemo.android.voice

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.core.content.ContextCompat
import app.lemo.android.ui.CallGate

/**
 * Escucha el micrófono sin reconocer nada, solo para saber cuándo alguien empieza a hablar (ver
 * VoiceDetector). El audio no se guarda ni sale del móvil. Se maneja desde el hilo principal.
 */
class VoiceGate(private val context: Context) : CallGate {
    private val main = Handler(Looper.getMainLooper())
    private var session: Session? = null

    private class Session(val record: AudioRecord, val effects: List<() -> Unit>) {
        @Volatile
        var running = true
        lateinit var thread: Thread
    }

    @SuppressLint("MissingPermission")
    override fun start(speaking: Boolean, onVoice: () -> Unit): Boolean {
        stop()
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return false
        // En una llamada de teléfono el micrófono es suyo.
        if (context.getSystemService(AudioManager::class.java).mode != AudioManager.MODE_NORMAL) return false
        var record: AudioRecord? = null
        return try {
            val min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            record = AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                maxOf(min, FRAME * 2 * 8),
            )
            if (record.state != AudioRecord.STATE_INITIALIZED) throw IllegalStateException("sin micrófono")
            val effects = effects(record.audioSessionId)
            record.startRecording()
            val current = Session(record, effects)
            val detector = if (speaking) VoiceDetector.speaking() else VoiceDetector.quiet()
            current.thread = Thread({
                val buffer = ShortArray(FRAME)
                while (current.running) {
                    val read = current.record.read(buffer, 0, buffer.size)
                    if (read <= 0) break
                    if (detector.feed(buffer, read)) {
                        main.post { if (session === current) onVoice() }
                        break
                    }
                }
            }, "lemo-voz")
            session = current
            current.thread.start()
            true
        } catch (e: RuntimeException) {
            Log.w("LemoCall", "No se pudo escuchar mientras tanto: ${e.javaClass.simpleName}")
            record?.release()
            false
        }
    }

    private fun effects(audioSession: Int): List<() -> Unit> {
        val release = mutableListOf<() -> Unit>()
        runCatching {
            if (AcousticEchoCanceler.isAvailable()) {
                AcousticEchoCanceler.create(audioSession)?.let { it.enabled = true; release.add(it::release) }
            }
            if (NoiseSuppressor.isAvailable()) {
                NoiseSuppressor.create(audioSession)?.let { it.enabled = true; release.add(it::release) }
            }
        }
        return release
    }

    /** Al volver, el micrófono está libre. */
    override fun stop() {
        val current = session ?: return
        session = null
        current.running = false
        // Detener desbloquea la lectura; se libera cuando el hilo ya no la usa.
        runCatching { current.record.stop() }
        runCatching { current.thread.join(300) }
        current.effects.forEach { runCatching(it) }
        current.record.release()
    }

    private companion object {
        const val RATE = 16_000
        const val FRAME = RATE * VoiceDetector.FRAME_MS / 1000
    }
}

/** Foco de audio de la llamada y lo que dice el móvil sobre el eco y los auriculares. */
class CallAudio(context: Context, private val onLost: () -> Unit) {
    private val manager = context.getSystemService(AudioManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private var request: AudioFocusRequest? = null

    private val listener = AudioManager.OnAudioFocusChangeListener { change ->
        if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
            val permanent = change == AudioManager.AUDIOFOCUS_LOSS
            // El modo de llamada de teléfono puede tardar un instante en verse. Las pérdidas pasajeras
            // sin él son del propio reconocedor o de un aviso: la llamada sigue.
            main.postDelayed({
                if (request != null && (permanent || manager.mode != AudioManager.MODE_NORMAL)) onLost()
            }, 700)
        }
    }

    fun take() {
        release()
        val next = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setOnAudioFocusChangeListener(listener, main)
            .build()
        request = next
        manager.requestAudioFocus(next)
    }

    fun release() {
        request?.let { manager.abandonAudioFocusRequest(it) }
        request = null
    }

    val echoCanceler: Boolean by lazy { runCatching { AcousticEchoCanceler.isAvailable() }.getOrDefault(false) }

    fun headset(): Boolean = manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any {
        it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET || it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
            it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
            it.type == AudioDeviceInfo.TYPE_USB_HEADSET
    }
}
