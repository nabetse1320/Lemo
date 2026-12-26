package app.lemo.android.share

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import app.lemo.android.MainActivity

/** Acción con la que ShareActivity entrega lo compartido a MainActivity. */
const val ACTION_SHARE_IN = "app.lemo.android.SHARE_IN"
private const val EXTRA_REJECTED = "app.lemo.android.SHARE_REJECTED"

/** Más URIs de estas no se miran: caben 10 adjuntos por mensaje. */
private const val MAX_URIS = 50

/**
 * Lee y valida lo que trae el intent. Se usa al recibirlo y otra vez en MainActivity, que está
 * exportada y puede recibirlo de cualquiera. Tipos equivocados en los extras no hacen fallar.
 */
@Suppress("DEPRECATION")
fun readShared(intent: Intent, packageName: String): SharedContent = runCatching {
    val texts = intent.getCharSequenceArrayListExtra(Intent.EXTRA_TEXT)
        ?: listOfNotNull(intent.getCharSequenceExtra(Intent.EXTRA_TEXT))
    val subject = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString()
    var streams: List<Uri> = when (val extra = intent.extras?.get(Intent.EXTRA_STREAM)) {
        is Uri -> listOf(extra)
        is List<*> -> extra.filterIsInstance<Uri>()
        else -> emptyList()
    }
    val clip = intent.clipData
    if (streams.isEmpty() && clip != null) streams = (0 until minOf(clip.itemCount, MAX_URIS)).mapNotNull { clip.getItemAt(it)?.uri }
    val found = streams.distinct()
    val accepted = found.take(MAX_URIS).filter { isAcceptedUri(it.scheme, it.authority, packageName) }
    SharedContent(
        sharedText(subject, texts.map { it.toString() }),
        accepted.map { it.toString() },
        rejected = found.size - accepted.size + intent.getIntExtra(EXTRA_REJECTED, 0).coerceIn(0, MAX_URIS),
    )
}.getOrDefault(SharedContent("", emptyList()))

/** El intent para MainActivity, con permiso de lectura sobre los archivos aceptados. */
fun forwardIntent(context: Context, content: SharedContent): Intent {
    val intent = Intent(context, MainActivity::class.java)
        .setAction(ACTION_SHARE_IN)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        .putExtra(Intent.EXTRA_TEXT, content.text)
        .putExtra(EXTRA_REJECTED, content.rejected)
    if (content.uris.isNotEmpty()) {
        val uris = ArrayList(content.uris.map(Uri::parse))
        // El permiso viaja con los clipData.
        val clip = ClipData.newRawUri("", uris.first())
        uris.drop(1).forEach { clip.addItem(ClipData.Item(it)) }
        intent.clipData = clip
        intent.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    return intent
}
