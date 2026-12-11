package app.lemo.android.files

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import app.lemo.android.net.LemoConnection
import app.lemo.android.net.LemoException
import app.lemo.android.net.httpError
import app.lemo.android.net.networkError
import app.lemo.android.protocol.SharedFile
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.URLEncoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Request

/** Archivo guardado en el móvil: `uri` sirve para abrirlo y compartirlo. */
data class SavedFile(val uri: Uri, val name: String, val mime: String)

/**
 * Descarga archivos compartidos por Lemo con GET /v1/tools/download?path=… en streaming.
 * Android 10+: carpeta pública Descargas (MediaStore, sin permisos extra).
 * Android 8-9: carpeta de Descargas de la app (no requiere permiso de almacenamiento).
 */
class FileDownloader(private val context: Context) {

    suspend fun download(conn: LemoConnection, file: SharedFile, onProgress: (Float) -> Unit): SavedFile =
        withContext(Dispatchers.IO) {
            val encodedPath = URLEncoder.encode(file.path, "UTF-8").replace("+", "%20")
            val request = Request.Builder()
                .url("${conn.baseUrl}/v1/tools/download?path=$encodedPath")
                .header("Authorization", "Bearer ${conn.token}")
                .build()
            try {
                conn.client.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) throw httpError(response.code, response.body?.string().orEmpty())
                    val body = response.body ?: throw LemoException("El portátil no envió el archivo.")
                    val total = body.contentLength().takeIf { it > 0 } ?: file.size
                    val name = safeFileName(file.name)
                    val mime = mimeTypeFor(name)
                    body.byteStream().use { input ->
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            saveToDownloads(input, name, mime, total, onProgress)
                        } else {
                            saveToAppDownloads(input, name, mime, total, onProgress)
                        }
                    }
                }
            } catch (e: IOException) {
                throw networkError(e)
            }
        }

    /** Intent para abrir un archivo guardado con la app que corresponda. */
    fun openIntent(saved: SavedFile): Intent =
        Intent(Intent.ACTION_VIEW)
            .setDataAndType(saved.uri, saved.mime)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)

    private fun saveToDownloads(
        input: InputStream,
        name: String,
        mime: String,
        total: Long,
        onProgress: (Float) -> Unit,
    ): SavedFile {
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name)
            put(MediaStore.Downloads.MIME_TYPE, mime)
            // Pendiente hasta terminar: otras apps no ven un archivo a medias.
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: throw LemoException("No se pudo crear el archivo en Descargas.")
        try {
            val out = resolver.openOutputStream(uri)
                ?: throw IOException("No se pudo abrir el archivo de destino.")
            out.use { copy(input, it, total, onProgress) }
            resolver.update(
                uri,
                ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) },
                null,
                null,
            )
            return SavedFile(uri, name, mime)
        } catch (e: Exception) {
            resolver.delete(uri, null, null)
            throw if (e is IOException) LemoException("No se pudo guardar el archivo en el móvil.") else e
        }
    }

    private fun saveToAppDownloads(
        input: InputStream,
        name: String,
        mime: String,
        total: Long,
        onProgress: (Float) -> Unit,
    ): SavedFile {
        val dir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir
        dir.mkdirs()
        val target = uniqueFile(dir, name)
        try {
            FileOutputStream(target).use { copy(input, it, total, onProgress) }
        } catch (e: IOException) {
            target.delete()
            throw LemoException("No se pudo guardar el archivo en el móvil.")
        }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", target)
        return SavedFile(uri, target.name, mime)
    }

    private fun copy(input: InputStream, out: OutputStream, total: Long, onProgress: (Float) -> Unit) {
        val buffer = ByteArray(64 * 1024)
        var done = 0L
        onProgress(0f)
        while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            out.write(buffer, 0, read)
            done += read
            if (total > 0) onProgress((done.toFloat() / total).coerceAtMost(1f))
        }
        onProgress(1f)
    }

    private fun uniqueFile(dir: File, name: String): File {
        val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
        val stem = name.substring(0, dot)
        val ext = name.substring(dot)
        var candidate = File(dir, name)
        var n = 1
        while (candidate.exists()) {
            candidate = File(dir, "$stem ($n)$ext")
            n++
        }
        return candidate
    }

    companion object {
        /** Quita rutas y caracteres no válidos en nombres de archivo. */
        fun safeFileName(raw: String): String {
            val base = raw.substringAfterLast('/').substringAfterLast('\\')
            val cleaned = base.replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]"), "_").trim().take(120)
            return cleaned.ifEmpty { "archivo" }
        }

        fun mimeTypeFor(name: String): String {
            val ext = name.substringAfterLast('.', "").lowercase()
            return MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
        }
    }
}
