package app.lemo.android.net

import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import app.lemo.android.protocol.LemoJson
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Request

// Pantalla del portátil casi en directo (GET /v1/screen/stream, ver src/shared/host-protocol.ts):
// registros [tipo][longitud de 4 bytes][datos].

const val STREAM_FRAME = 1
const val STREAM_PING = 2
const val STREAM_END = 3
const val STREAM_MAX_RECORD = 4 * 1024 * 1024

/** El host cerró el stream y dijo por qué; `code` es el del protocolo (screen_disabled, replaced…). */
class ScreenStreamEnd(message: String, val code: String) : Exception(message)

/** Separa los registros de `input`, llegue como llegue, reutilizando el mismo búfer. */
class RecordReader(private val input: InputStream, private val maxBytes: Int = STREAM_MAX_RECORD) {
    var type = 0
        private set
    var length = 0
        private set
    /** Datos del último registro (solo los primeros `length` bytes). */
    var data = ByteArray(64 * 1024)
        private set
    private val header = ByteArray(5)

    /** false al acabar limpiamente; IOException si se corta a medias o un registro pasa del máximo. */
    fun next(): Boolean {
        val first = input.read(header, 0, header.size)
        if (first < 0) return false
        fill(header, first, header.size)
        type = header[0].toInt() and 0xff
        var size = 0L
        for (i in 1..4) size = (size shl 8) or (header[i].toLong() and 0xff)
        if (size > maxBytes) throw IOException("Registro demasiado grande")
        length = size.toInt()
        if (data.size < length) data = ByteArray(minOf(maxBytes, maxOf(length, data.size * 2)))
        fill(data, 0, length)
        return true
    }

    private fun fill(into: ByteArray, from: Int, to: Int) {
        var at = from
        while (at < to) {
            val read = input.read(into, at, to - at)
            if (read < 0) throw EOFException("Se cortó a medias")
            at += read
        }
    }
}

object ScreenApi {
    /** El host manda un latido cada ~2 s: si pasa esto sin nada, la conexión está muerta. */
    private const val READ_TIMEOUT_S = 10L

    /**
     * Lee el stream hasta que se corte (siempre acaba lanzando) o se cancele la corrutina, que cierra
     * la conexión en el acto. `onRecord` recibe el búfer del lector: debe copiar lo que guarde.
     * Un portátil anterior responde 404.
     */
    suspend fun stream(
        c: LemoConnection,
        fps: Int,
        onOpen: (width: Int, height: Int) -> Unit,
        onRecord: (type: Int, data: ByteArray, length: Int) -> Unit,
    ): Unit = withContext(Dispatchers.IO) {
        val builder = Request.Builder().get().url(c.baseUrl + "/v1/screen/stream?fps=$fps")
        c.token?.let { builder.header("Authorization", "Bearer $it") }
        val call = c.client.newBuilder().readTimeout(READ_TIMEOUT_S, TimeUnit.SECONDS).build().newCall(builder.build())
        // La lectura bloquea el hilo: solo cerrando la llamada se entera de que ya no hace falta.
        val canceller = launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                awaitCancellation()
            } finally {
                call.cancel()
            }
        }
        try {
            call.execute().use { response ->
                if (!response.isSuccessful) throw httpError(response.code, response.body?.string().orEmpty())
                val width = response.header("X-Lemo-Width")?.toIntOrNull()
                val height = response.header("X-Lemo-Height")?.toIntOrNull()
                val body = response.body
                if (width == null || height == null || body == null) throw LemoException("El portátil no envió la imagen.")
                onOpen(width, height)
                val reader = RecordReader(body.byteStream())
                while (reader.next()) {
                    ensureActive()
                    if (reader.type == STREAM_END) throw endOf(reader.data.decodeToString(0, reader.length))
                    onRecord(reader.type, reader.data, reader.length)
                }
                throw LemoException("Se cortó la imagen del portátil.")
            }
        } catch (e: IOException) {
            ensureActive()
            throw networkError(e)
        } finally {
            canceller.cancel()
        }
    }

    internal fun endOf(json: String): ScreenStreamEnd {
        val body = runCatching { LemoJson.parseToJsonElement(json).jsonObject }.getOrNull()
        fun text(name: String) = runCatching { body?.get(name)?.jsonPrimitive?.content }.getOrNull()
        return ScreenStreamEnd(text("message") ?: "Se cortó la imagen del portátil.", text("error").orEmpty())
    }
}
