package app.lemo.android.notify

/** Edad máxima de un aviso del host para mostrarlo: lo más viejo es un reenvío del buffer al reconectar. */
const val MAX_NOTICE_AGE_MS = 10 * 60 * 1000L

/** Un aviso solo se muestra si el host lo emitió hace poco (`at` en ms; 0 = desconocido). */
fun isRecent(at: Long, now: Long, maxAgeMs: Long = MAX_NOTICE_AGE_MS): Boolean =
    at > 0L && now - at <= maxAgeMs

/**
 * Ids ya avisados, con tope: al pasar de [capacity] salen los más viejos. Se guarda como texto
 * (un id por línea) en SharedPreferences, así que sobrevive a reinicios de la app.
 */
class SeenIds(private val capacity: Int = DEFAULT_CAPACITY, initial: List<String> = emptyList()) {
    private val order = ArrayDeque<String>()

    init {
        initial.forEach { add(it) }
    }

    /** Anota el id. Devuelve true si es nuevo (hay que avisar), false si ya estaba. */
    fun add(id: String): Boolean {
        if (id.isEmpty() || id in order) return false
        order.addLast(id)
        while (order.size > capacity) order.removeFirst()
        return true
    }

    operator fun contains(id: String): Boolean = id in order

    fun toStorage(): String = order.joinToString("\n")

    companion object {
        const val DEFAULT_CAPACITY = 100

        fun fromStorage(raw: String?, capacity: Int = DEFAULT_CAPACITY): SeenIds =
            SeenIds(capacity, raw?.split('\n')?.filter { it.isNotEmpty() }.orEmpty())
    }
}
