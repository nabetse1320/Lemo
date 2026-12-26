package app.lemo.android.data

import app.lemo.android.protocol.LemoJson
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer

/** Conversaciones con borrador que se guardan; al pasar el tope sale el que lleva más sin tocarse. */
const val MAX_DRAFTS = 30

@Serializable
private data class Draft(val key: String, val text: String)

/** Lo escrito y sin enviar, por conversación (sessionId null = «conversación nueva»). */
class Drafts(initial: String? = null, private val capacity: Int = MAX_DRAFTS) {
    private val entries = LinkedHashMap<String, String>()

    init {
        initial?.let { raw ->
            runCatching { LemoJson.decodeFromString(SERIALIZER, raw).forEach { put(it.key, it.text) } }
        }
    }

    @Synchronized
    fun get(sessionId: String?): String = entries[sessionId.orEmpty()].orEmpty()

    /** Guarda el borrador (vacío = se borra). Devuelve true si cambió algo. */
    @Synchronized
    fun put(sessionId: String?, text: String): Boolean {
        val key = sessionId.orEmpty()
        if (text.isBlank()) return entries.remove(key) != null
        if (entries[key] == text) return false
        // Se quita antes para que pase a ser el más reciente.
        entries.remove(key)
        entries[key] = text
        while (entries.size > capacity) entries.remove(entries.keys.first())
        return true
    }

    /** Se envió `sent`: el borrador sobra, salvo que ya se haya escrito otra cosa. */
    @Synchronized
    fun removeIfSent(sessionId: String?, sent: String): Boolean {
        val key = sessionId.orEmpty()
        if (entries[key]?.trim() != sent.trim()) return false
        entries.remove(key)
        return true
    }

    @Synchronized
    fun clear(): Boolean {
        if (entries.isEmpty()) return false
        entries.clear()
        return true
    }

    /** Para guardar en disco; null si no queda ninguno. */
    @Synchronized
    fun encode(): String? =
        if (entries.isEmpty()) null else LemoJson.encodeToString(SERIALIZER, entries.map { Draft(it.key, it.value) })

    private companion object {
        val SERIALIZER = ListSerializer(Draft.serializer())
    }
}

/**
 * Borradores en disco: se escriben con una pausa tras la última tecla (o ya, con [flush]), fuera del
 * hilo principal y siempre en orden.
 */
class DraftStore(
    private val scope: CoroutineScope,
    private val load: () -> String?,
    private val save: (String?) -> Unit,
    private val writer: CoroutineDispatcher = Dispatchers.IO.limitedParallelism(1),
) {
    private val drafts by lazy { Drafts(load()) }
    private var pending: Job? = null

    fun get(sessionId: String?): String = drafts.get(sessionId)

    fun set(sessionId: String?, text: String) {
        if (drafts.put(sessionId, text)) schedule(SAVE_DELAY_MS)
    }

    fun removeIfSent(sessionId: String?, sent: String) {
        if (drafts.removeIfSent(sessionId, sent)) schedule(0L)
    }

    fun remove(sessionId: String) {
        if (drafts.put(sessionId, "")) schedule(0L)
    }

    fun clear() {
        if (drafts.clear()) schedule(0L)
    }

    /** Guarda ya lo que esté esperando (al salir de la conversación o pasar a segundo plano). */
    @Synchronized
    fun flush() {
        if (pending?.isActive == true) schedule(0L)
    }

    @Synchronized
    private fun schedule(delayMs: Long) {
        pending?.cancel()
        pending = scope.launch(writer) {
            delay(delayMs)
            // Se toma el estado al escribir: la última escritura siempre deja lo último.
            runCatching { save(drafts.encode()) }
        }
    }

    private companion object {
        const val SAVE_DELAY_MS = 700L
    }
}
