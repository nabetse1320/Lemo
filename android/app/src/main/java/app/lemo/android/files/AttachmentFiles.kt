package app.lemo.android.files

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import app.lemo.android.share.safeAttachmentName
import app.lemo.android.ui.Attachment
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream

/** Datos y copias en caché (cacheDir/adjuntos) de los archivos que se van a enviar. */
object AttachmentFiles {
    private fun dir(context: Context) = File(context.cacheDir, "adjuntos")

    /**
     * Nombre, tipo y tamaño de un archivo elegido o compartido (key = 0, la pone quien llama). Se copia
     * a la caché si el sistema no da el tamaño o si `copy` (lo compartido: el permiso de su URI puede
     * perderse antes de enviar). Uno mayor que `maxBytes` vuelve con su tamaño y sin copiar entero.
     * null si no se pudo abrir.
     */
    fun describe(context: Context, uri: Uri, maxBytes: Long, copy: Boolean): Attachment? = try {
        val resolver = context.contentResolver
        var name = ""
        var size = -1L
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cur ->
            if (cur.moveToFirst()) {
                val n = cur.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val s = cur.getColumnIndex(OpenableColumns.SIZE)
                if (n >= 0 && !cur.isNull(n)) name = cur.getString(n).orEmpty()
                if (s >= 0 && !cur.isNull(s)) size = cur.getLong(s)
            }
        }
        val mime = resolver.getType(uri).orEmpty()
        name = safeAttachmentName(name)
        if (name.isEmpty()) {
            val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime)
            name = "archivo-${System.currentTimeMillis()}" + (ext?.let { ".$it" } ?: "")
        }
        var finalUri = uri
        if (size <= maxBytes && (copy || size < 0)) {
            // El nombre del archivo no se usa en el disco: podría no caber o traer cualquier cosa.
            val target = File(dir(context).apply { mkdirs() }, System.nanoTime().toString())
            try {
                val input = resolver.openInputStream(uri) ?: throw IOException("No pude abrir el archivo.")
                size = input.use { source -> target.outputStream().use { copyUpTo(source, it, maxBytes) } }
            } catch (e: Exception) {
                target.delete()
                throw e
            }
            if (size > maxBytes) target.delete() else finalUri = Uri.fromFile(target)
        }
        Attachment(0L, finalUri.toString(), name, mime, size)
    } catch (e: Exception) {
        null
    }

    /** Copia como mucho maxBytes + 1: un resultado mayor que maxBytes es «demasiado grande». */
    private fun copyUpTo(input: InputStream, out: OutputStream, maxBytes: Long): Long {
        val buffer = ByteArray(64 * 1024)
        var done = 0L
        while (done <= maxBytes) {
            val read = input.read(buffer)
            if (read < 0) break
            out.write(buffer, 0, read)
            done += read
        }
        return done
    }

    /** Borra la copia de un adjunto que ya no hace falta (los de otras apps no se tocan). */
    fun delete(context: Context, attachment: Attachment) {
        val uri = Uri.parse(attachment.uri)
        if (uri.scheme != "file") return
        val file = File(uri.path ?: return)
        if (file.parentFile == dir(context)) file.delete()
    }

    /** Al arrancar: las copias de antes ya no las usa nadie (los adjuntos solo viven en memoria). */
    fun deleteOlderThan(context: Context, millis: Long) {
        dir(context).listFiles()?.filter { it.lastModified() < millis }?.forEach { it.delete() }
    }
}
