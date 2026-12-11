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

/** Espera antes de reintentar la conexión SSE: 1, 2, 5 y luego 10 segundos. */
object ReconnectBackoff {
    private val delaysMs = longArrayOf(1_000L, 2_000L, 5_000L, 10_000L)

    /** Retraso para el intento número `attempt` (0 = primero). */
    fun delayMs(attempt: Int): Long = delaysMs[attempt.coerceIn(0, delaysMs.lastIndex)]
}
