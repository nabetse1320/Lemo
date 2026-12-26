package app.lemo.android.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.lemo.android.files.SavedFile
import app.lemo.android.files.Thumb
import app.lemo.android.protocol.MediaKind
import app.lemo.android.protocol.SharedFile
import app.lemo.android.protocol.formatDuration
import app.lemo.android.protocol.groupFiles
import app.lemo.android.protocol.mediaAspect
import app.lemo.android.protocol.mediaKind

/** Lo que el chat necesita para las vistas previas (app y Lemo flotante). */
interface ChatMedia {
    /** La que ya está en memoria: al volver a un mensaje no parpadea. */
    fun peek(file: SharedFile): Thumb?

    /** null: sin vista previa. */
    suspend fun thumb(file: SharedFile): Thumb?

    /** Ver a pantalla completa (imagen) o reproducir (vídeo). */
    fun open(file: SharedFile)
}

/** Archivos de un mensaje de Lemo: imágenes y vídeos con vista previa; lo demás, su tarjeta. */
@Composable
fun SharedFiles(
    files: List<FileItem>,
    media: ChatMedia?,
    onDownload: (fileId: String) -> Unit,
    onOpen: (SavedFile) -> Unit,
) {
    val card: @Composable (FileItem) -> Unit = { item ->
        Spacer(Modifier.height(10.dp))
        FileCard(file = item, onDownload = { onDownload(item.id) }, onOpen = onOpen)
    }
    val byId = files.associateBy { it.id }
    groupFiles(files.map { it.file }).forEach { group ->
        key(group.first().id) {
            if (media == null || mediaKind(group.first()) == null) {
                group.forEach { file -> byId[file.id]?.let { card(it) } }
            } else {
                val previews = group.map { file -> key(file.id) { file to rememberThumb(file, media) } }
                MediaGroup(previews.filter { !it.second.failed }, media)
                // Sin miniatura (portátil anterior, archivo borrado): la tarjeta de siempre.
                previews.filter { it.second.failed }.forEach { (file, _) -> byId[file.id]?.let { card(it) } }
            }
        }
    }
}

private data class ThumbState(val thumb: Thumb?, val failed: Boolean)

@Composable
private fun rememberThumb(file: SharedFile, media: ChatMedia): ThumbState {
    val state by produceState(ThumbState(media.peek(file), false), file.id) {
        if (value.thumb == null) {
            val thumb = media.thumb(file)
            value = ThumbState(thumb, thumb == null)
        }
    }
    return state
}

/** Una imagen sola a su proporción; varias seguidas, en cuadrícula de dos. */
@Composable
private fun MediaGroup(previews: List<Pair<SharedFile, ThumbState>>, media: ChatMedia) {
    if (previews.isEmpty()) return
    Spacer(Modifier.height(10.dp))
    val single = previews.singleOrNull()
    if (single != null) {
        val (file, state) = single
        // El hueco sale de las medidas que manda el portátil: nada salta al cargar.
        val ratio = mediaAspect(file.width, file.height)
        Column(Modifier.widthIn(max = minOf(280f, 320f * ratio).dp)) {
            MediaTile(file, state.thumb, media, crop = false, Modifier.fillMaxWidth().aspectRatio(ratio))
            MediaCaption(file)
        }
        return
    }
    Column(Modifier.widthIn(max = 360.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        previews.chunked(2).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                row.forEach { (file, state) ->
                    Column(Modifier.weight(1f)) {
                        MediaTile(file, state.thumb, media, crop = true, Modifier.fillMaxWidth().aspectRatio(1f))
                        MediaCaption(file)
                    }
                }
                if (row.size == 1) Spacer(Modifier.weight(1f))
            }
        }
    }
}

@Composable
private fun MediaCaption(file: SharedFile) {
    // Un vídeo sin pie se reconoce por su nombre.
    val text = file.caption?.takeIf { it.isNotBlank() }
        ?: file.name.takeIf { mediaKind(file) == MediaKind.Video }
        ?: return
    Text(
        text,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 3,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.padding(top = 4.dp),
    )
}

@Composable
private fun MediaTile(file: SharedFile, thumb: Thumb?, media: ChatMedia, crop: Boolean, modifier: Modifier) {
    val video = mediaKind(file) == MediaKind.Video
    val label = file.caption?.takeIf { it.isNotBlank() } ?: file.name
    val duration = thumb?.duration?.let(::formatDuration)
    Box(
        modifier
            .clip(RoundedCornerShape(14.dp))
            .background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.07f))
            .clickable(onClickLabel = if (video) "Reproducir" else "Ver en grande", role = Role.Button) { media.open(file) }
            .semantics {
                contentDescription = if (video) "Vídeo: $label${duration?.let { ", $it" }.orEmpty()}" else "Imagen: $label"
            },
        contentAlignment = Alignment.Center,
    ) {
        if (thumb != null) {
            Image(
                thumb.image,
                contentDescription = null,
                contentScale = if (crop) ContentScale.Crop else ContentScale.Fit,
                modifier = Modifier.fillMaxSize(),
            )
        } else if (!video) {
            CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
        }
        if (video) {
            Box(
                Modifier.size(48.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.55f)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Filled.PlayArrow, contentDescription = null, tint = Color.White, modifier = Modifier.size(30.dp))
            }
            if (duration != null) {
                Text(
                    duration,
                    style = MaterialTheme.typography.labelSmall,
                    color = Color.White,
                    modifier = Modifier
                        .align(Alignment.BottomEnd)
                        .padding(6.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(Color.Black.copy(alpha = 0.6f))
                        .padding(horizontal = 6.dp, vertical = 2.dp),
                )
            }
        }
    }
}
