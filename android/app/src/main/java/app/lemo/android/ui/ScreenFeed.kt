package app.lemo.android.ui

// Lo que se puede decidir sin Android sobre la pantalla en directo: qué fotograma se pinta y cuándo
// volver a intentarlo o seguir con las capturas sueltas. Puro: se prueba en la JVM.

/**
 * Buzón del último fotograma: el lector deja y el decodificador recoge; si va por detrás, los
 * intermedios se pierden. Los búferes se reutilizan.
 */
class LatestFrame {
    class Frame(val data: ByteArray, val length: Int)

    private var pending: ByteArray? = null
    private var pendingLength = 0
    private var spare: ByteArray? = null

    @Synchronized
    fun put(data: ByteArray, length: Int) {
        var buffer = pending ?: spare.also { spare = null }
        if (buffer == null || buffer.size < length) buffer = ByteArray(length + length / 4)
        data.copyInto(buffer, 0, 0, length)
        pending = buffer
        pendingLength = length
    }

    @Synchronized
    fun take(): Frame? {
        val buffer = pending ?: return null
        pending = null
        return Frame(buffer, pendingLength)
    }

    /** El decodificador ya terminó con él. */
    @Synchronized
    fun recycle(frame: Frame) {
        spare = frame.data
    }
}

/**
 * Qué hacer cuando se acaba un intento de ver en directo: cuánto seguir con capturas sueltas antes de
 * reintentarlo (0 = reconectar ya; null = no volver a intentarlo).
 */
class StreamPolicy {
    private var failures = 0
    var unsupported = false
        private set

    fun after(status: Int, code: String, livedMs: Long): Long? {
        // Un portátil anterior no conoce la ruta.
        if (status == 404) {
            unsupported = true
            return null
        }
        if (code == "screen_resized") return 0
        // Había funcionado un rato: casi seguro un corte suelto.
        if (livedMs >= STABLE_MS) {
            failures = 0
            return 0
        }
        failures = minOf(failures + 1, 8)
        return minOf(FIRST_WAIT_MS shl (failures - 1), MAX_WAIT_MS)
    }

    companion object {
        const val STABLE_MS = 8_000L
        const val FIRST_WAIT_MS = 10_000L
        const val MAX_WAIT_MS = 60_000L
    }
}
