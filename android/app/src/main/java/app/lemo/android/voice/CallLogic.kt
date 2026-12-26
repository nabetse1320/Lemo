package app.lemo.android.voice

import kotlin.math.log10
import kotlin.math.max

// Lo que se decide en una llamada sin necesidad de Android: quién tiene el micrófono y cuándo lo que
// entra por él es la voz de alguien. Puro: se prueba en la JVM.

/**
 * Dueño del micrófono. Solo puede ser uno: o el detector de voz (GATE, escucha sin reconocer) o el
 * reconocedor de Android.
 */
enum class Mic { OFF, GATE_SPEAKING, GATE_THINKING, RECOGNIZER }

data class CallMoment(
    /** Lemo está leyendo en voz alta (o tiene mensajes por leer). */
    val speaking: Boolean,
    /** Lemo está trabajando. */
    val thinking: Boolean,
    /** Espera a que el usuario conteste algo en la pantalla. */
    val waitingUser: Boolean,
    /** El detector oyó voz y el reconocedor la está captando. */
    val userTalking: Boolean,
    /** Se puede cortar a Lemo con la voz mientras habla. */
    val bargeIn: Boolean,
    /** Se puede intercalar lo que se diga mientras trabaja. */
    val interject: Boolean,
)

fun micFor(m: CallMoment): Mic = when {
    m.userTalking -> Mic.RECOGNIZER
    m.waitingUser -> Mic.OFF
    m.speaking -> if (m.bargeIn) Mic.GATE_SPEAKING else Mic.OFF
    // Sin reconocedor mientras piensa: se reiniciaría una y otra vez (pitidos y batería).
    m.thinking -> if (m.interject) Mic.GATE_THINKING else Mic.OFF
    else -> Mic.RECOGNIZER
}

/**
 * Sin elección guardada, cortar a Lemo hablando solo se activa si el móvil cancela el eco o suena por
 * auriculares: es mejor que no se pueda cortar a que se corte solo.
 */
fun bargeInDefault(saved: Boolean?, echoCanceler: Boolean, headset: Boolean): Boolean =
    saved ?: (echoCanceler || headset)

/** Nivel del trozo en dB respecto al máximo (dBFS): 0 es lo más fuerte; el silencio, -90. */
fun levelDb(samples: ShortArray, count: Int = samples.size): Double {
    if (count <= 0) return -90.0
    var sum = 0.0
    for (i in 0 until count) {
        val s = samples[i] / 32768.0
        sum += s * s
    }
    return max(-90.0, 10 * log10(sum / count + 1e-12))
}

/**
 * Detecta voz sostenida con un umbral que se adapta al ruido de fondo (el eco que quede de Lemo
 * incluido). Se alimenta con trozos de 20 ms. Un golpe o un chasquido no bastan.
 */
class VoiceDetector(
    /** Por encima del fondo para contar como voz. */
    private val marginDb: Double,
    /** Nunca se cuenta como voz algo por debajo de este nivel. */
    private val minDb: Double,
) {
    /** Niveles recientes: los últimos RECENT se juzgan contra los anteriores (el fondo). */
    private val history = ArrayDeque<Double>()

    fun feed(samples: ShortArray, count: Int = samples.size): Boolean = feedDb(levelDb(samples, count))

    fun feedDb(db: Double): Boolean {
        history.addLast(db)
        if (history.size > BACKGROUND + RECENT) history.removeFirst()
        val older = history.size - RECENT
        // Los primeros instantes solo sirven para conocer el ruido que hay.
        if (older < CALIBRATION) return false
        val background = history.take(older).sorted()[(older - 1) * 8 / 10]
        val threshold = max(minDb, background + marginDb)
        return history.takeLast(RECENT).count { it >= threshold } >= LOUD_NEEDED
    }

    companion object {
        const val FRAME_MS = 20
        const val CALIBRATION = 25
        const val BACKGROUND = 150
        const val RECENT = 14
        const val LOUD_NEEDED = 10

        /** Mientras Lemo habla se exige más: lo que queda de su voz no debe cortarle. */
        fun speaking() = VoiceDetector(marginDb = 12.0, minDb = -38.0)

        fun quiet() = VoiceDetector(marginDb = 10.0, minDb = -42.0)
    }
}
