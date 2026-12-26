package app.lemo.android.voice

import kotlin.math.PI
import kotlin.math.pow
import kotlin.math.sin
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CallLogicTest {

    private val random = Random(7)
    private var clock = 0

    /** Trozo de 20 ms: ruido a `noiseDb` más, si lo hay, un tono modulado como el habla a `voiceDb`. */
    private fun frame(noiseDb: Double? = null, voiceDb: Double? = null): ShortArray {
        fun amplitude(db: Double) = 10.0.pow(db / 20) * 32767
        return ShortArray(320) {
            val t = clock++ / 16_000.0
            var v = 0.0
            // Ruido uniforme: su valor eficaz es la amplitud entre raíz de 3.
            if (noiseDb != null) v += (random.nextDouble() * 2 - 1) * amplitude(noiseDb) * 1.732
            if (voiceDb != null) {
                // Sílabas a 4 por segundo sobre una fundamental de 180 Hz.
                val syllable = 0.55 + 0.45 * sin(2 * PI * 4 * t)
                v += sin(2 * PI * 180 * t) * amplitude(voiceDb) * 1.414 * syllable * 1.3
            }
            v.coerceIn(-32767.0, 32767.0).toInt().toShort()
        }
    }

    /** Milisegundos hasta que detecta, o null. */
    private fun detect(detector: VoiceDetector, frames: Int, make: (Int) -> ShortArray): Int? {
        for (i in 0 until frames) if (detector.feed(make(i))) return (i + 1) * VoiceDetector.FRAME_MS
        return null
    }

    private val both get() = listOf(VoiceDetector.quiet(), VoiceDetector.speaking())

    @Test
    fun silence_neverTriggers() {
        for (d in both) assertNull(detect(d, 500) { ShortArray(320) })
    }

    @Test
    fun constantNoise_evenLoud_isBackground() {
        for (level in listOf(-55.0, -35.0, -20.0)) {
            for (d in both) assertNull("ruido a $level", detect(d, 500) { frame(noiseDb = level) })
        }
    }

    @Test
    fun shortThump_doesNotTrigger() {
        for (d in both) {
            assertNull(detect(d, 300) { if (it in 100..105) frame(noiseDb = -10.0) else frame(noiseDb = -60.0) })
        }
    }

    @Test
    fun echoOfItsOwnVoice_doesNotTrigger() {
        // Lo que queda de la voz de Lemo tras cancelar el eco: parecido al habla, pero flojo.
        for (echo in listOf(-55.0, -45.0)) {
            val detector = VoiceDetector.speaking()
            assertNull("eco a $echo", detect(detector, 600) { frame(noiseDb = -65.0, voiceDb = echo) })
        }
        // Más fuerte, pero ya sonando cuando empezó a escuchar: es el fondo.
        assertNull(detect(VoiceDetector.speaking(), 600) { frame(noiseDb = -65.0, voiceDb = -28.0) })
    }

    @Test
    fun realVoice_triggersSoon() {
        for (d in both) {
            val at = detect(d, 300) { if (it < 100) frame(noiseDb = -60.0) else frame(noiseDb = -60.0, voiceDb = -22.0) }
            assertTrue("tarda: $at", at != null && at in 2_000..2_500)
        }
    }

    @Test
    fun realVoice_overTheEchoAndNoise_triggers() {
        val at = detect(VoiceDetector.speaking(), 400) {
            if (it < 150) frame(noiseDb = -55.0, voiceDb = -42.0) else frame(noiseDb = -55.0, voiceDb = -18.0)
        }
        assertTrue("no se oyó: $at", at != null && at in 3_000..3_500)
    }

    @Test
    fun nothingTriggersWhileCalibrating() {
        val detector = VoiceDetector.quiet()
        for (i in 0 until VoiceDetector.CALIBRATION + VoiceDetector.RECENT - 1) assertFalse(detector.feed(frame(voiceDb = -10.0)))
    }

    @Test
    fun level_isInDecibels() {
        assertEquals(-90.0, levelDb(ShortArray(320)), 0.001)
        assertEquals(0.0, levelDb(ShortArray(320) { Short.MIN_VALUE }), 0.001)
        assertEquals(-6.0, levelDb(ShortArray(320) { 16384 }), 0.1)
    }

    @Test
    fun oneOwnerOfTheMicrophone() {
        val idle = CallMoment(speaking = false, thinking = false, waitingUser = false, userTalking = false, bargeIn = true, interject = true)
        assertEquals(Mic.RECOGNIZER, micFor(idle))
        assertEquals(Mic.GATE_SPEAKING, micFor(idle.copy(speaking = true, thinking = true)))
        assertEquals(Mic.OFF, micFor(idle.copy(speaking = true, bargeIn = false)))
        assertEquals(Mic.GATE_THINKING, micFor(idle.copy(thinking = true)))
        assertEquals(Mic.OFF, micFor(idle.copy(thinking = true, interject = false)))
        assertEquals(Mic.OFF, micFor(idle.copy(waitingUser = true)))
        assertEquals(Mic.RECOGNIZER, micFor(idle.copy(userTalking = true, speaking = true, waitingUser = true)))
    }

    @Test
    fun withoutEchoCancellation_bargeInStartsOffOnTheSpeaker() {
        assertFalse(bargeInDefault(null, echoCanceler = false, headset = false))
        assertTrue(bargeInDefault(null, echoCanceler = true, headset = false))
        assertTrue(bargeInDefault(null, echoCanceler = false, headset = true))
        assertFalse(bargeInDefault(false, echoCanceler = true, headset = true))
        assertTrue(bargeInDefault(true, echoCanceler = false, headset = false))
    }
}
