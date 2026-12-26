package app.lemo.android.ui

import android.app.Application
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.widget.MediaController
import android.widget.VideoView
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.lemo.android.data.LemoRepository
import app.lemo.android.files.FileDownloader
import app.lemo.android.files.MediaCache
import app.lemo.android.files.Thumb
import app.lemo.android.net.LemoException
import app.lemo.android.protocol.MAX_PLAY_BYTES
import app.lemo.android.protocol.MediaKind
import app.lemo.android.protocol.SharedFile
import app.lemo.android.protocol.mediaKind
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** Lo que se está viendo y qué pasa con «Guardar» o «Compartir» (el texto que se muestra debajo). */
data class Viewing(val file: SharedFile, val status: String? = null, val busy: Boolean = false)

/** Estado de las vistas previas, común a la app y a Lemo flotante (lo guarda AppViewModel). */
class MediaHost(
    private val app: Application,
    private val repo: LemoRepository,
    private val scope: CoroutineScope,
) : ChatMedia {
    private val _viewing = MutableStateFlow<Viewing?>(null)
    val viewing: StateFlow<Viewing?> = _viewing.asStateFlow()

    override fun peek(file: SharedFile): Thumb? = repo.media.peek(file)

    override suspend fun thumb(file: SharedFile): Thumb? = repo.media.thumb(file)

    override fun open(file: SharedFile) {
        _viewing.value = Viewing(file)
    }

    fun close() {
        _viewing.value = null
    }

    suspend fun original(file: SharedFile, onProgress: (Float) -> Unit): File = repo.media.original(file, onProgress)

    fun save(file: SharedFile) = act(file, "Guardando…") {
        repo.download(file) { progress -> report(file, "Guardando… ${(progress * 100).toInt()} %", busy = true) }
        "Guardado en Descargas."
    }

    fun share(file: SharedFile) = act(file, "Preparando…") {
        val copy = repo.media.shareCopy(file) {}
        val uri = FileProvider.getUriForFile(app, "${app.packageName}.fileprovider", copy)
        val send = Intent(Intent.ACTION_SEND)
            .setType(file.mime ?: FileDownloader.mimeTypeFor(copy.name))
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        send.clipData = ClipData.newRawUri(copy.name, uri)
        app.startActivity(Intent.createChooser(send, "Compartir").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        null
    }

    private fun act(file: SharedFile, starting: String, block: suspend () -> String?) {
        if (_viewing.value?.busy == true) return
        report(file, starting, busy = true)
        scope.launch {
            val status = try {
                block()
            } catch (e: LemoException) {
                e.message
            } catch (e: IOException) {
                "No se pudo preparar el archivo."
            } catch (e: ActivityNotFoundException) {
                "No hay ninguna app para compartirlo."
            }
            report(file, status, busy = false)
        }
    }

    private fun report(file: SharedFile, status: String?, busy: Boolean) {
        val current = _viewing.value ?: return
        if (current.file.id == file.id) _viewing.value = current.copy(status = status, busy = busy)
    }
}

/** Pantalla completa: imagen con zoom o vídeo, con «Guardar» y «Compartir». */
@Composable
fun MediaViewer(host: MediaHost) {
    val viewing by host.viewing.collectAsStateWithLifecycle()
    val current = viewing ?: return
    val file = current.file
    Dialog(onDismissRequest = host::close, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Column(Modifier.fillMaxSize().background(Color.Black)) {
            Row(Modifier.fillMaxWidth().padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = host::close) {
                    Icon(Icons.Filled.Close, contentDescription = "Cerrar", tint = Color.White)
                }
                Text(
                    file.caption?.takeIf { it.isNotBlank() } ?: file.name,
                    color = Color.White,
                    style = MaterialTheme.typography.bodyMedium,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(end = 12.dp),
                )
            }
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                if (mediaKind(file) == MediaKind.Video) VideoContent(host, file) else ImageContent(host, file)
            }
            current.status?.let {
                Text(
                    it,
                    color = Color.White,
                    style = MaterialTheme.typography.labelMedium,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                )
            }
            Row(
                Modifier.fillMaxWidth().padding(12.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterHorizontally),
            ) {
                Button(onClick = { host.save(file) }, enabled = !current.busy) { Text("Guardar") }
                OutlinedButton(onClick = { host.share(file) }, enabled = !current.busy) { Text("Compartir", color = Color.White) }
            }
        }
    }
}

@Composable
private fun ImageContent(host: MediaHost, file: SharedFile) {
    var image by remember(file.id) { mutableStateOf<ImageBitmap?>(host.peek(file)?.image) }
    var error by remember(file.id) { mutableStateOf<String?>(null) }
    var scale by remember(file.id) { mutableFloatStateOf(1f) }
    var offset by remember(file.id) { mutableStateOf(Offset.Zero) }
    var size by remember { mutableStateOf(IntSize.Zero) }

    LaunchedEffect(file.id) {
        // Primero la miniatura; el original, para poder ampliar, cuando llegue.
        if (image == null) image = host.thumb(file)?.image
        try {
            MediaCache.decodeFull(host.original(file) {})?.let { image = it }
        } catch (e: LemoException) {
            error = e.message
        } catch (e: IOException) {
            error = "No se pudo abrir la imagen."
        }
    }

    fun clamp(value: Offset, at: Float) = Offset(
        value.x.coerceIn(-size.width * (at - 1) / 2, size.width * (at - 1) / 2),
        value.y.coerceIn(-size.height * (at - 1) / 2, size.height * (at - 1) / 2),
    )

    Box(
        Modifier
            .fillMaxSize()
            .clipToBounds()
            .onSizeChanged { size = it }
            .pointerInput(file.id) {
                detectTransformGestures { centroid, pan, zoom, _ ->
                    val next = (scale * zoom).coerceIn(1f, 6f)
                    // El punto bajo los dedos se queda bajo los dedos.
                    val from = centroid - Offset(size.width / 2f, size.height / 2f)
                    offset = clamp(from - (from - offset) * (next / scale) + pan, next)
                    scale = next
                }
            }
            .pointerInput(file.id) {
                detectTapGestures(onDoubleTap = {
                    scale = if (scale > 1f) 1f else 2.5f
                    offset = Offset.Zero
                })
            },
        contentAlignment = Alignment.Center,
    ) {
        image?.let {
            Image(
                it,
                contentDescription = file.caption ?: file.name,
                contentScale = ContentScale.Fit,
                modifier = Modifier.fillMaxSize().graphicsLayer(
                    scaleX = scale,
                    scaleY = scale,
                    translationX = offset.x,
                    translationY = offset.y,
                ),
            )
        }
        error?.let { Notice(it) }
    }
}

/** El vídeo se descarga a la caché privada y se reproduce con el reproductor de Android. */
@Composable
private fun VideoContent(host: MediaHost, file: SharedFile) {
    if (file.size > MAX_PLAY_BYTES) {
        Notice("Es demasiado grande para verlo aquí. Guárdalo y ábrelo con otra app.")
        return
    }
    var path by remember(file.id) { mutableStateOf<String?>(null) }
    var progress by remember(file.id) { mutableFloatStateOf(0f) }
    var error by remember(file.id) { mutableStateOf<String?>(null) }

    LaunchedEffect(file.id) {
        try {
            path = host.original(file) { progress = it }.absolutePath
        } catch (e: LemoException) {
            error = e.message
        } catch (e: IOException) {
            error = "No se pudo descargar el vídeo."
        }
    }

    val ready = path
    val failed = error
    when {
        failed != null -> Notice(failed)
        ready == null -> Column(Modifier.padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            LinearProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth())
            Notice("Descargando… ${(progress * 100).toInt()} %")
        }
        else -> AndroidView(
            factory = { context ->
                VideoView(context).apply {
                    val controls = MediaController(context)
                    controls.setAnchorView(this)
                    setMediaController(controls)
                    setOnPreparedListener {
                        start()
                        controls.show()
                    }
                    setOnErrorListener { _, _, _ ->
                        error = "No se pudo reproducir. Guárdalo y ábrelo con otra app."
                        true
                    }
                    setVideoPath(ready)
                }
            },
            onRelease = { it.stopPlayback() },
        )
    }
}

@Composable
private fun Notice(text: String) {
    Text(
        text,
        color = Color.White,
        style = MaterialTheme.typography.bodyMedium,
        textAlign = TextAlign.Center,
        modifier = Modifier.padding(16.dp),
    )
}
