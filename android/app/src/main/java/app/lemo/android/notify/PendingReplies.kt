package app.lemo.android.notify

import app.lemo.android.data.LiveEvent
import app.lemo.android.protocol.LemoJson
import app.lemo.android.protocol.SessionTurn
import app.lemo.android.protocol.withSpeakerName
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer

/** Holgura entre la hora del portátil que estima el móvil y la que traen sus eventos y turnos. */
const val CLOCK_SLACK_MS = 15_000L

/** Una respuesta más vieja que esto ya no se avisa (móvil apagado o sin red mucho tiempo). */
const val MAX_REPLY_AGE_MS = 12 * 60 * 60 * 1000L

/**
 * Petición de este móvil que aún no ha terminado. `sentAt` es la hora del envío según el reloj del
 * portátil; `queued`, los mensajes en cola que Lemo todavía no ha leído (clientId).
 */
@Serializable
data class PendingReply(val sentAt: Long, val queued: List<String> = emptyList())

/** Envío en marcha: hasta que el portátil responde no se sabe en qué conversación quedó ni cómo. */
class SendTicket internal constructor(
    internal val sessionId: String?,
    internal val clientId: String,
    internal val sentAt: Long,
) {
    /** Conversaciones en las que Lemo leyó este mensaje antes de que llegara la respuesta del envío. */
    internal val read = mutableSetOf<String>()

    /** Finales llegados antes que la respuesta del envío, por conversación. */
    internal val early = mutableMapOf<String, LiveEvent>()

    internal fun mayBe(id: String) = sessionId == null || sessionId == id
}

/**
 * Lleva la cuenta de las conversaciones con una petición pendiente de este móvil, para avisar una
 * sola vez cuando terminan. Se guarda con `save` en cada cambio: sobrevive a que Android mate el
 * proceso. Las tareas programadas no pasan por aquí (no las envía el móvil).
 */
class PendingReplies(
    initial: String? = null,
    private val capacity: Int = 30,
    private val save: (String) -> Unit = {},
) {
    private val entries = LinkedHashMap<String, PendingReply>()
    private val sending = mutableListOf<SendTicket>()

    init {
        initial?.let { raw -> runCatching { entries.putAll(LemoJson.decodeFromString(SERIALIZER, raw)) } }
    }

    @Synchronized
    fun begin(sessionId: String?, clientId: String, now: Long): SendTicket =
        SendTicket(sessionId, clientId, now).also { sending += it }

    /** El envío falló: no queda nada pendiente por él. */
    @Synchronized
    fun abort(ticket: SendTicket) {
        sending -= ticket
    }

    /**
     * El portátil aceptó el envío. Devuelve el final de la respuesta si llegó antes que esta
     * confirmación (hay que procesarlo otra vez), o null.
     */
    @Synchronized
    fun complete(ticket: SendTicket, sessionId: String, queued: Boolean): LiveEvent? {
        // Ya no está: se detuvo, se borró la conversación o se desemparejó mientras se enviaba.
        if (!sending.remove(ticket)) return null
        val alreadyRead = sessionId in ticket.read
        val previous = entries.remove(sessionId)
        entries[sessionId] = if (queued) {
            val base = previous ?: PendingReply(ticket.sentAt)
            if (alreadyRead) base else base.copy(queued = base.queued + ticket.clientId)
        } else {
            // Turno nuevo: el portátil estaba libre, así que nada anterior sigue en cola.
            PendingReply(ticket.sentAt)
        }
        while (entries.size > capacity) entries.remove(entries.keys.first())
        persist()
        // Si quedó en cola sin leer, el final visto era del turno anterior.
        return if (!queued || alreadyRead) ticket.early[sessionId] else null
    }

    /** Lemo leyó (o descartó) esos mensajes en cola. */
    @Synchronized
    fun read(sessionId: String, ids: List<String>) {
        for (ticket in sending) {
            if (ticket.mayBe(sessionId) && ticket.clientId in ids) {
                ticket.read += sessionId
                ticket.early.remove(sessionId)
            }
        }
        val entry = entries[sessionId] ?: return
        val left = entry.queued - ids.toSet()
        if (left.size == entry.queued.size) return
        entries[sessionId] = entry.copy(queued = left)
        persist()
    }

    /**
     * Llegó el final (respuesta o error) de una conversación. true = era la petición pendiente: se
     * quita y hay que avisar. Con mensajes en cola sin leer no termina: Lemo sigue con ellos.
     */
    @Synchronized
    fun finish(live: LiveEvent): Boolean {
        val entry = entries[live.sessionId]
        if (entry == null) {
            sending.filter { it.mayBe(live.sessionId) }.forEach { it.early[live.sessionId] = live }
            return false
        }
        // Un final anterior al envío (reenviado al reconectar) es de otra petición.
        if (live.at > 0L && live.at < entry.sentAt - CLOCK_SLACK_MS) return false
        if (entry.queued.isNotEmpty()) return false
        entries.remove(live.sessionId)
        persist()
        return true
    }

    /**
     * El mismo final, llegado por FCM: el portátil solo lo manda cuando ya no queda nada en cola, aunque
     * este móvil no se enterara de que Lemo leyó los mensajes (la app estaba cerrada).
     */
    @Synchronized
    fun finishPushed(live: LiveEvent): Boolean {
        val entry = entries[live.sessionId]
        if (entry != null && live.at >= entry.sentAt - CLOCK_SLACK_MS) entries[live.sessionId] = entry.copy(queued = emptyList())
        return finish(live)
    }

    /**
     * Hay una petición con mensajes que constan en cola. Si aun así llega un final, puede que el
     * móvil no se enterara de que Lemo los leyó (la app se actualizó, o Android la cerró, justo entonces).
     */
    @Synchronized
    fun waitsForQueue(sessionId: String): Boolean = entries[sessionId]?.queued?.isNotEmpty() == true

    /**
     * Quita la petición tras comprobar en el portátil que ya no trabaja en ella. false si mientras
     * tanto cambió (otro envío, o ya se avisó).
     */
    @Synchronized
    fun claim(sessionId: String, expected: PendingReply): Boolean {
        if (entries[sessionId] != expected || sending.any { it.sessionId == sessionId }) return false
        entries.remove(sessionId)
        persist()
        return true
    }

    /** Detenida, borrada o atendida en una llamada. Devuelve lo que había, por si hay que reponerlo. */
    @Synchronized
    fun forget(sessionId: String): PendingReply? {
        sending.removeAll { it.sessionId == sessionId }
        return entries.remove(sessionId)?.also { persist() }
    }

    /** No se pudo detener: la petición sigue pendiente. */
    @Synchronized
    fun restore(sessionId: String, entry: PendingReply) {
        if (sessionId in entries) return
        entries[sessionId] = entry
        persist()
    }

    @Synchronized
    fun clear() {
        entries.clear()
        sending.clear()
        persist()
    }

    @Synchronized
    fun snapshot(): Map<String, PendingReply> = LinkedHashMap(entries)

    private fun persist() = save(LemoJson.encodeToString(SERIALIZER, entries))

    private companion object {
        val SERIALIZER = MapSerializer(String.serializer(), PendingReply.serializer())
    }
}

/** Cómo acabó una petición según el historial. `text` null: terminó sin dejar respuesta. */
data class ReplyOutcome(val text: String?, val at: Long)

/** Para cuando el evento del final no llegó (proceso muerto, hueco en el flujo): se mira el historial. */
fun replyOutcome(turns: List<SessionTurn>, sentAt: Long): ReplyOutcome {
    val last = turns.lastOrNull()
    return if (last != null && last.role != "user" && last.at >= sentAt - CLOCK_SLACK_MS) {
        ReplyOutcome(withSpeakerName(last.text), last.at)
    } else {
        ReplyOutcome(null, sentAt)
    }
}
