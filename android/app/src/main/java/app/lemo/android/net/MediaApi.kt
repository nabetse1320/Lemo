package app.lemo.android.net

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.URLEncoder
import kotlin.coroutines.coroutineContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import okhttp3.Request
import okhttp3.Response

/** Miniatura que hizo el portátil; `duration` solo en vídeos. */
class ThumbBytes(val bytes: ByteArray, val duration: Int?)

/** Miniaturas y archivos para las vistas previas (ver GET /v1/tools/thumb y /download). */
object MediaApi {
    private const val MAX_THUMB_BYTES = 2L * 1024 * 1024

    /** Un portátil anterior responde 404: se muestra la tarjeta de siempre. */
    suspend fun thumb(c: LemoConnection, path: String, width: Int): ThumbBytes =
        get(c, "/v1/tools/thumb?w=$width&path=${encode(path)}") { response ->
            val body = response.body ?: throw LemoException("El portátil no envió la imagen.")
            val out = ByteArrayOutputStream()
            body.byteStream().use { input ->
                val buffer = ByteArray(16 * 1024)
                while (true) {
                    val read = input.read(buffer)
                    if (read < 0) break
                    if (out.size() + read > MAX_THUMB_BYTES) throw LemoException("La vista previa es demasiado grande.")
                    out.write(buffer, 0, read)
                }
            }
            ThumbBytes(out.toByteArray(), response.header("X-Lemo-Duration")?.toIntOrNull())
        }

    /** Descarga a `dest` (una ruta privada de la app), cortando si pasa de `maxBytes`. */
    suspend fun fetch(c: LemoConnection, path: String, dest: File, maxBytes: Long, onProgress: (Float) -> Unit) {
        val job = coroutineContext
        get(c, "/v1/tools/download?path=${encode(path)}") { response ->
            val body = response.body ?: throw LemoException("El portátil no envió el archivo.")
            val total = body.contentLength()
            if (total > maxBytes) throw LemoException("Es demasiado grande para verlo aquí.")
            body.byteStream().use { input ->
                dest.outputStream().use { out ->
                    val buffer = ByteArray(64 * 1024)
                    var done = 0L
                    while (true) {
                        job.ensureActive()
                        val read = input.read(buffer)
                        if (read < 0) break
                        done += read
                        if (done > maxBytes) throw LemoException("Es demasiado grande para verlo aquí.")
                        out.write(buffer, 0, read)
                        if (total > 0) onProgress((done.toFloat() / total).coerceAtMost(1f))
                    }
                    // Una conexión cortada no puede pasar por un archivo completo.
                    if (total > 0 && done != total) throw LemoException("La descarga se cortó.")
                }
            }
        }
    }

    private suspend fun <T> get(c: LemoConnection, route: String, read: (Response) -> T): T =
        withContext(Dispatchers.IO) {
            val builder = Request.Builder().get().url(c.baseUrl + route)
            c.token?.let { builder.header("Authorization", "Bearer $it") }
            try {
                c.client.newCall(builder.build()).execute().use { response ->
                    if (!response.isSuccessful) throw httpError(response.code, response.body?.string().orEmpty())
                    read(response)
                }
            } catch (e: IOException) {
                throw networkError(e)
            }
        }

    private fun encode(value: String): String = URLEncoder.encode(value, "UTF-8").replace("+", "%20")
}
