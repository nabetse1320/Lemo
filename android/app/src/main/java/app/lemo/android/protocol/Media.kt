package app.lemo.android.protocol

// Vista previa de imágenes y vídeos compartidos: lo que se puede decidir sin Android.

enum class MediaKind { Image, Video }

/** Mayor que esto, un vídeo no se reproduce dentro de la app: solo se guarda. */
const val MAX_PLAY_BYTES = 200L * 1024 * 1024

/** Mayor que esto, una imagen no se abre a pantalla completa. */
const val MAX_VIEW_BYTES = 30L * 1024 * 1024

private val IMAGE_MIMES = setOf("image/jpeg", "image/png", "image/webp", "image/gif")
private val IMAGE_EXTENSIONS = setOf("jpg", "jpeg", "png", "webp", "gif")
private val VIDEO_EXTENSIONS = setOf("mp4", "m4v", "mov", "webm", "mkv", "3gp", "avi")

/** Qué vista previa tiene un archivo: por su tipo o, si el portátil no lo dice, por la extensión. */
fun mediaKind(file: SharedFile): MediaKind? {
    // Solo el portátil sirve miniaturas.
    if (file.machine != "host") return null
    val mime = file.mime
    if (!mime.isNullOrBlank()) {
        return when {
            mime in IMAGE_MIMES -> MediaKind.Image
            mime.startsWith("video/") -> MediaKind.Video
            else -> null
        }
    }
    return when (file.name.substringAfterLast('.', "").lowercase()) {
        in IMAGE_EXTENSIONS -> MediaKind.Image
        in VIDEO_EXTENSIONS -> MediaKind.Video
        else -> null
    }
}

/** Proporción (ancho / alto) del hueco que se reserva antes de cargar; acotada para que no salga una tira. */
fun mediaAspect(width: Int?, height: Int?): Float {
    if (width == null || height == null || width <= 0 || height <= 0) return 16f / 10f
    return (width.toFloat() / height).coerceIn(0.42f, 2.4f)
}

/** "0:07", "3:25", "1:02:03". */
fun formatDuration(seconds: Int): String {
    val s = seconds.coerceAtLeast(0)
    val hours = s / 3600
    val rest = "${(s % 3600) / 60}".let { if (hours > 0) it.padStart(2, '0') else it } + ":" + "${s % 60}".padStart(2, '0')
    return if (hours > 0) "$hours:$rest" else rest
}

/** inSampleSize (potencia de 2) para que el lado mayor no pase de `maxSide`. */
fun sampleSize(width: Int, height: Int, maxSide: Int): Int {
    var sample = 1
    while (maxOf(width, height) / sample > maxSide) sample *= 2
    return sample
}

/** Las imágenes seguidas van juntas (cuadrícula); lo demás, de uno en uno y en su orden. */
fun groupFiles(files: List<SharedFile>): List<List<SharedFile>> {
    val groups = mutableListOf<MutableList<SharedFile>>()
    var images = false
    for (file in files) {
        val image = mediaKind(file) == MediaKind.Image
        if (image && images) groups.last().add(file) else groups.add(mutableListOf(file))
        images = image
    }
    return groups
}

/** Un archivo de la caché en disco. */
data class CachedFile(val name: String, val size: Long, val used: Long)

/** Qué borrar para que la caché no pase de `maxBytes`: primero lo que hace más que no se usa; `keep` se queda. */
fun cacheEviction(files: List<CachedFile>, maxBytes: Long, keep: String? = null): List<String> {
    var total = files.sumOf { it.size }
    val out = mutableListOf<String>()
    for (file in files.sortedBy { it.used }) {
        if (total <= maxBytes) break
        if (file.name == keep) continue
        out.add(file.name)
        total -= file.size
    }
    return out
}
