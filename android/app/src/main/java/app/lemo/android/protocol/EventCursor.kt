package app.lemo.android.protocol

/**
 * Cursor del flujo de eventos: último `seq` recibido y `epoch` del host. Sirve para reconectar con
 * GET /v1/agent/events?after=<seq>&epoch=<epoch> y para descartar duplicados.
 */
class EventCursor {
    /** Resultado de aceptar un sobre. */
    enum class Verdict {
        /** Evento nuevo: hay que aplicarlo. */
        FRESH,

        /** Ya se aplicó (reconexión solapada): ignorar. */
        DUPLICATE,

        /** El host reinició (epoch distinto): recargar todo; el sobre no se aplica. */
        EPOCH_CHANGED,
    }

    var seq: Long = 0L
        private set

    var epoch: String? = null
        private set

    /** Clasifica el sobre y avanza el cursor. */
    fun accept(envelope: AgentEnvelope): Verdict {
        val known = epoch
        return when {
            known == null -> {
                epoch = envelope.epoch
                seq = envelope.seq
                Verdict.FRESH
            }
            envelope.epoch != known -> {
                epoch = envelope.epoch
                seq = envelope.seq
                Verdict.EPOCH_CHANGED
            }
            envelope.seq <= seq -> Verdict.DUPLICATE
            else -> {
                seq = envelope.seq
                Verdict.FRESH
            }
        }
    }

    /** Query string para reconectar: "?after=<seq>" y, si se conoce, "&epoch=<epoch>". */
    fun query(): String {
        val base = "?after=$seq"
        return epoch?.let { "$base&epoch=$it" } ?: base
    }

    /** Olvida el cursor (al emparejar otro host o al desemparejar). */
    fun reset() {
        seq = 0L
        epoch = null
    }
}

/**
 * Espera antes de reintentar la conexión SSE. Con la app delante: 1, 2, 5 y luego 10 segundos. En
 * segundo plano sigue creciendo hasta 1 minuto para no gastar batería. Sin red no sirve insistir: se
 * espera al aviso del sistema, con un reintento lento por si no llega.
 */
object ReconnectBackoff {
    private val foregroundMs = longArrayOf(1_000L, 2_000L, 5_000L, 10_000L)
    private val backgroundMs = longArrayOf(1_000L, 2_000L, 5_000L, 10_000L, 20_000L, 40_000L, 60_000L)

    const val OFFLINE_FOREGROUND_MS = 30_000L
    const val OFFLINE_BACKGROUND_MS = 5 * 60_000L

    /**
     * Retraso para el intento número `attempt` (0 = primero). Si no se puede saber si hay red,
     * `hasNetwork` debe ser true: así se reintenta siempre.
     */
    fun delayMs(attempt: Int, hasNetwork: Boolean = true, foreground: Boolean = true): Long {
        if (!hasNetwork) return if (foreground) OFFLINE_FOREGROUND_MS else OFFLINE_BACKGROUND_MS
        val delays = if (foreground) foregroundMs else backgroundMs
        return delays[attempt.coerceIn(0, delays.lastIndex)]
    }
}
