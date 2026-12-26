package app.lemo.android.files

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.os.Build
import android.util.LruCache
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import app.lemo.android.net.LemoException
import app.lemo.android.net.ThumbBytes
import app.lemo.android.protocol.CachedFile
import app.lemo.android.protocol.MAX_PLAY_BYTES
import app.lemo.android.protocol.MAX_VIEW_BYTES
import app.lemo.android.protocol.MediaKind
import app.lemo.android.protocol.SharedFile
import app.lemo.android.protocol.cacheEviction
import app.lemo.android.protocol.mediaKind
import app.lemo.android.protocol.sampleSize
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

/** Miniatura lista para pintar; `duration` en segundos, solo de vídeos. */
class Thumb(val image: ImageBitmap, val duration: Int?)

/**
 * Caché de las vistas previas, en memoria y en la carpeta de caché privada, con topes. Se borra al
 * desemparejar. Toda la lectura y decodificación va fuera del hilo principal.
 */
class MediaCache(
    private val dir: File,
    private val fetchThumb: suspend (SharedFile) -> ThumbBytes,
    private val fetchFile: suspend (SharedFile, File, Long, (Float) -> Unit) -> Unit,
) {
    private val memory = object : LruCache<String, Thumb>(
        (Runtime.getRuntime().maxMemory() / 16).coerceAtMost(24L * 1024 * 1024).toInt(),
    ) {
        override fun sizeOf(key: String, value: Thumb): Int = value.image.width * value.image.height * 4
    }

    /** Las que el portátil dijo que no puede hacer: no se vuelven a pedir en cada desplazamiento. */
    private val unavailable: MutableSet<String> = ConcurrentHashMap.newKeySet()
    private val gate = Semaphore(2)
    /** Los archivos completos, de uno en uno: dos a la vez se pisarían la copia a medias. */
    private val downloads = Mutex()

    /** Sube al borrar: lo que llegue de antes no se guarda. */
    @Volatile
    private var generation = 0

    fun peek(file: SharedFile): Thumb? = memory.get(key(file))

    /** null: no hay vista previa (se muestra la tarjeta de siempre). */
    suspend fun thumb(file: SharedFile): Thumb? {
        val key = key(file)
        memory.get(key)?.let { return it }
        if (key in unavailable) return null
        return gate.withPermit {
            memory.get(key) ?: withContext(Dispatchers.IO) {
                val born = generation
                try {
                    val saved = dir.listFiles { f -> f.name.startsWith("t-$key-") }?.firstOrNull()
                    val bytes: ByteArray
                    val duration: Int?
                    if (saved != null) {
                        bytes = saved.readBytes()
                        duration = saved.name.substringAfterLast('-').toIntOrNull()
                        saved.setLastModified(System.currentTimeMillis())
                    } else {
                        val got = fetchThumb(file)
                        bytes = got.bytes
                        duration = got.duration
                    }
                    val bitmap = decode(bytes, THUMB_SIDE) ?: return@withContext null
                    val thumb = Thumb(bitmap.asImageBitmap(), duration)
                    if (born != generation) return@withContext null
                    memory.put(key, thumb)
                    if (saved == null) store("t-$key-${duration ?: "x"}", bytes, born)
                    thumb
                } catch (e: LemoException) {
                    // Sin red se reintentará; si el portátil responde que no, no hace falta insistir.
                    if (e.status in 400..501 && e.status != 401 && e.status != 429) unavailable.add(key)
                    null
                } catch (e: IOException) {
                    null
                }
            }
        }
    }

    /** El archivo completo en la caché privada, para verlo grande, reproducirlo o compartirlo. */
    suspend fun original(file: SharedFile, onProgress: (Float) -> Unit): File = downloads.withLock { fetchOriginal(file, onProgress) }

    private suspend fun fetchOriginal(file: SharedFile, onProgress: (Float) -> Unit): File = withContext(Dispatchers.IO) {
        val born = generation
        val name = "o-${key(file)}"
        val target = File(dir, name)
        if (target.isFile && target.length() > 0) {
            target.setLastModified(System.currentTimeMillis())
            return@withContext target
        }
        val max = if (mediaKind(file) == MediaKind.Image) MAX_VIEW_BYTES else MAX_PLAY_BYTES
        if (file.size > max) throw LemoException("Es demasiado grande para verlo aquí.")
        val part = File(dir, "$name.part")
        try {
            dir.mkdirs()
            fetchFile(file, part, max, onProgress)
            if (born != generation || !part.renameTo(target)) throw LemoException("No se pudo guardar la vista previa.")
        } finally {
            part.delete()
        }
        trim("o-", MAX_ORIGINAL_BYTES, name)
        target
    }

    /** Copia con su nombre, en la única carpeta de la caché que puede leer otra app (FileProvider). */
    suspend fun shareCopy(file: SharedFile, onProgress: (Float) -> Unit): File {
        val source = original(file, onProgress)
        return withContext(Dispatchers.IO) {
            val share = File(dir, "share")
            // Solo la última compartida: no hace falta guardar más.
            share.deleteRecursively()
            share.mkdirs()
            source.copyTo(File(share, FileDownloader.safeFileName(file.name)), overwrite = true)
        }
    }

    fun clear() {
        generation++
        memory.evictAll()
        unavailable.clear()
        dir.deleteRecursively()
    }

    private fun store(name: String, bytes: ByteArray, born: Int) {
        try {
            dir.mkdirs()
            val file = File(dir, name)
            file.writeBytes(bytes)
            if (born != generation) file.delete() else trim("t-", MAX_THUMBS_BYTES, name)
        } catch (e: IOException) {
            // Sin sitio: se queda solo en memoria.
        }
    }

    private fun trim(prefix: String, max: Long, keep: String) {
        val files = dir.listFiles { f -> f.isFile && f.name.startsWith(prefix) } ?: return
        cacheEviction(files.map { CachedFile(it.name, it.length(), it.lastModified()) }, max, keep)
            .forEach { File(dir, it).delete() }
    }

    private fun key(file: SharedFile): String =
        MessageDigest.getInstance("SHA-256")
            .digest("${file.id}\n${file.path}\n${file.size}".toByteArray())
            .take(12)
            .joinToString("") { "%02x".format(it) }

    companion object {
        private const val THUMB_SIDE = 960
        private const val VIEW_SIDE = 4096
        private const val MAX_THUMBS_BYTES = 32L * 1024 * 1024
        private const val MAX_ORIGINAL_BYTES = 300L * 1024 * 1024

        private fun decode(bytes: ByteArray, side: Int): Bitmap? {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
            val options = BitmapFactory.Options().apply { inSampleSize = sampleSize(bounds.outWidth, bounds.outHeight, side) }
            return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
        }

        /** Para pantalla completa. ImageDecoder respeta el giro EXIF de las fotos (Android 9+). */
        suspend fun decodeFull(file: File): ImageBitmap? = withContext(Dispatchers.IO) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
                        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                        decoder.setTargetSampleSize(sampleSize(info.size.width, info.size.height, VIEW_SIDE))
                    }.asImageBitmap()
                } else {
                    decode(file.readBytes(), VIEW_SIDE)?.asImageBitmap()
                }
            } catch (e: IOException) {
                null
            }
        }
    }
}
