package app.lemo.android.ui

import app.lemo.android.ui.theme.LocalGlass
import app.lemo.android.ui.theme.glassEdge
import app.lemo.android.ui.theme.accentBrush
import app.lemo.android.ui.theme.GlassSurface
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTransformGestures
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.foundation.border
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.lemo.android.files.SavedFile
import app.lemo.android.protocol.PendingApproval
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll

/**
 * Elemento del historial. El usuario va en burbuja a la derecha; Lemo escribe a todo el ancho
 * junto a su cara, como en un documento, para aprovechar la pantalla del móvil.
 */
@Composable
fun ChatItemView(
    item: ChatItem,
    onDownload: (itemKey: Long, fileId: String) -> Unit,
    onOpen: (SavedFile) -> Unit,
) {
    when (item) {
        is ChatItem.Note -> Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
            Surface(shape = RoundedCornerShape(50), color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.07f)) {
                Text(
                    text = item.text,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
                )
            }
        }
        is ChatItem.User -> Row(Modifier.fillMaxWidth().padding(start = 48.dp), horizontalArrangement = Arrangement.End) {
            // Burbuja propia: cristal con un velo de violeta y el canto morado.
            val bubble = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp, bottomStart = 22.dp, bottomEnd = 6.dp)
            // Sin efecto de cristal: el cristal es solo de la barra superior, la caja de escribir y el botón de bajar.
            Surface(
                shape = bubble,
                color = MaterialTheme.colorScheme.primary.copy(alpha = 0.14f),
                contentColor = MaterialTheme.colorScheme.onSurface,
            ) {
                Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
                    item.attachments.forEach { file ->
                        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(bottom = 4.dp)) {
                            Text(attachmentEmoji(file.kind))
                            Spacer(Modifier.width(6.dp))
                            Text(
                                "${file.name} · ${formatSize(file.size)}",
                                style = MaterialTheme.typography.bodyMedium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    if (item.text.isNotEmpty()) {
                        SelectionContainer {
                            Text(item.text, style = MaterialTheme.typography.bodyLarge)
                        }
                    }
                    if (item.queued || item.dropped) {
                        Text(
                            if (item.queued) "En cola · Lemo lo leerá en su siguiente paso" else "Lemo se detuvo antes de leerlo",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(top = 4.dp),
                        )
                    }
                }
            }
        }
        is ChatItem.Error -> LemoRow {
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = MaterialTheme.colorScheme.errorContainer,
                contentColor = MaterialTheme.colorScheme.onErrorContainer,
            ) {
                Row(Modifier.padding(12.dp), verticalAlignment = Alignment.Top) {
                    Icon(Icons.Filled.Warning, contentDescription = null, modifier = Modifier.size(18.dp).padding(top = 1.dp))
                    Spacer(Modifier.width(8.dp))
                    SelectionContainer { Text(item.text, style = MaterialTheme.typography.bodyMedium) }
                }
            }
        }
        is ChatItem.Lemo -> LemoRow(busy = item.streaming) {
            Column(Modifier.fillMaxWidth()) {
                if (item.streaming && item.text.isEmpty()) {
                    TypingDots(Modifier.padding(top = 10.dp))
                } else {
                    ReplyContent(item.text,item.streaming)
                }
                item.files.forEach { file ->
                    Spacer(Modifier.height(10.dp))
                    FileCard(
                        file = file,
                        onDownload = { onDownload(item.key, file.id) },
                        onOpen = onOpen,
                    )
                }
            }
        }
    }
}

/** Fila de Lemo: su cara pequeña a la izquierda y el contenido al lado. */
@Composable
private fun LemoRow(busy: Boolean = false, content: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
        LemoAvatar(size = 28.dp, busy = busy)
        Spacer(Modifier.width(10.dp))
        Box(Modifier.weight(1f)) { content() }
    }
}

/** Tres puntos que laten mientras llega la primera parte de la respuesta. */
@Composable
fun TypingDots(modifier: Modifier = Modifier) {
    val transition = rememberInfiniteTransition(label = "dots")
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        repeat(3) { i ->
            val a by transition.animateFloat(
                initialValue = 0.25f,
                targetValue = 1f,
                animationSpec = infiniteRepeatable(tween(520, delayMillis = i * 160), RepeatMode.Reverse),
                label = "dot$i",
            )
            Box(
                Modifier
                    .size(7.dp)
                    .alpha(a)
                    .clip(CircleShape)
                    .background(MaterialTheme.colorScheme.primary),
            )
        }
    }
}

/** Tarjeta de archivo compartido: nombre, tamaño, origen y «Descargar» / «Abrir». */
@Composable
fun FileCard(
    file: FileItem,
    onDownload: () -> Unit,
    onOpen: (SavedFile) -> Unit,
) {
    val origin = if (file.file.machine == "host") {
        "en ${file.file.hostName?.takeIf { it.isNotBlank() } ?: "el portátil"}"
    } else {
        "en el PC"
    }
    GlassSurface(
        shape = RoundedCornerShape(16.dp),
        modifier = Modifier.widthIn(max = 420.dp).fillMaxWidth(),
        liquid = false,
    ) {
        Row(
            modifier = Modifier.padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier
                    .size(40.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(MaterialTheme.colorScheme.primaryContainer),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = LemoIcons.File,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onPrimaryContainer,
                    modifier = Modifier.size(22.dp),
                )
            }
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = file.file.name,
                    style = MaterialTheme.typography.titleSmall,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = "${formatFileSize(file.file.size)} · $origin",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                when (val state = file.download) {
                    is DownloadState.Running -> {
                        Spacer(Modifier.height(6.dp))
                        LinearProgressIndicator(
                            progress = { state.progress },
                            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(2.dp)),
                        )
                    }
                    is DownloadState.Failed -> Text(
                        text = state.message,
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.error,
                    )
                    else -> Unit
                }
            }
            Spacer(Modifier.width(8.dp))
            when (val state = file.download) {
                DownloadState.Idle -> FilledTonalButton(onClick = onDownload) { Text("Descargar") }
                is DownloadState.Failed -> OutlinedButton(onClick = onDownload) { Text("Reintentar") }
                is DownloadState.Running -> Text(
                    text = "${(state.progress * 100).toInt()} %",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.primary,
                )
                is DownloadState.Saved -> TextButton(onClick = { onOpen(state.file) }) { Text("Abrir") }
            }
        }
    }
}

/**
 * Tarjeta de permiso: qué quiere hacer Lemo, los detalles en monoespaciado y «No» / «Permitir».
 * Si es una petición de ayuda (handoff: iniciar sesión, captcha…), «Cancelar» / «Ya terminé» y el
 * detalle como texto normal.
 */
@Composable
fun ApprovalCard(
    approval: PendingApproval,
    onAnswer: (id: String, allow: Boolean, choice: Int?) -> Unit,
    onOpenScreen: (() -> Unit)? = null,
) {
    val lines = approval.summary.lines()
    val first = lines.firstOrNull().orEmpty()
    val detail = lines.drop(1).joinToString("\n").trimEnd()
    val handoff = approval.isHandoff
    val accent = if (handoff) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.primary
    GlassSurface(
        shape = RoundedCornerShape(24.dp),
        tint = accent.copy(alpha = 0.14f),
        liquid = false,
        elevation = 6.dp,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
    ) {
        Column(Modifier.padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    Modifier
                        .size(28.dp)
                        .clip(CircleShape)
                        .background(
                            if (handoff) MaterialTheme.colorScheme.tertiaryContainer
                            else MaterialTheme.colorScheme.primaryContainer,
                        ),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        if (handoff) Icons.Filled.Person else Icons.Filled.Lock,
                        contentDescription = null,
                        tint = if (handoff) MaterialTheme.colorScheme.onTertiaryContainer
                        else MaterialTheme.colorScheme.onPrimaryContainer,
                        modifier = Modifier.size(16.dp),
                    )
                }
                Spacer(Modifier.width(10.dp))
                Text(
                    if (approval.choices.isNotEmpty()) "Lemo tiene una pregunta" else if (handoff) "Lemo necesita tu ayuda" else "Lemo pide permiso",
                    style = MaterialTheme.typography.labelLarge,
                    color = accent,
                )
            }
            Spacer(Modifier.height(10.dp))
            Text(first, style = MaterialTheme.typography.titleMedium)
            if (detail.isNotEmpty() && handoff) {
                Spacer(Modifier.height(6.dp))
                Text(
                    detail,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else if (detail.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    SelectionContainer {
                        Text(
                            text = detail,
                            fontFamily = FontFamily.Monospace,
                            fontSize = 12.5.sp,
                            lineHeight = 18.sp,
                            maxLines = 8,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.padding(10.dp),
                        )
                    }
                }
            }
            if (handoff && onOpenScreen != null) {
                Spacer(Modifier.height(14.dp))
                FilledTonalButton(onClick = onOpenScreen, modifier = Modifier.fillMaxWidth().height(46.dp)) {
                    Text("Abrir pantalla")
                }
                Text(
                    "Verás la pantalla del portátil y podrás tocar y escribir en ella.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 6.dp, start = 4.dp),
                )
            }
            Spacer(Modifier.height(14.dp))
            if (approval.choices.isNotEmpty()) {
                Column(Modifier.heightIn(max = 240.dp).verticalScroll(rememberScrollState())) {
                    approval.choices.forEachIndexed { index, label ->
                        Button(onClick = { onAnswer(approval.id, true, index) }, modifier = Modifier.fillMaxWidth()) {
                            Text(label)
                        }
                    }
                    OutlinedButton(onClick = { onAnswer(approval.id, false, null) }, modifier = Modifier.fillMaxWidth()) {
                        Text("Cancelar")
                    }
                }
            } else Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedButton(onClick = { onAnswer(approval.id, false, null) }, modifier = Modifier.weight(1f).height(46.dp)) {
                    Text(if (handoff) "Cancelar" else "No")
                }
                Button(onClick = { onAnswer(approval.id, true, null) }, modifier = Modifier.weight(1f).height(46.dp)) {
                    Text(if (handoff) "Ya terminé" else "Permitir")
                }
            }
        }
    }
}

/** Línea de estado sobre la caja de escritura (lo que Lemo está haciendo ahora). */
@Composable
fun StatusLine(text: String) {
    // Píldora de cristal: los mensajes pasan por debajo y el texto se sigue leyendo.
    Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)) {
        GlassSurface(shape = RoundedCornerShape(50), strong = true, liquid = false) {
            Row(
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp)
                Spacer(Modifier.width(10.dp))
                Text(
                    text = text,
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/**
 * Vista previa de la pantalla del host. Compacta: miniatura y texto en una fila; al tocarla se
 * abre a todo el ancho, donde se puede hacer zoom con dos dedos.
 */
@Composable
fun ScreenPreviewCard(
    preview: ScreenPreview,
    onToggle: () -> Unit,
    onClose: () -> Unit,
) {
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    val ratio = if (preview.width > 0 && preview.height > 0) preview.width.toFloat() / preview.height else 16f / 9f
    val description = "Lo que ve Lemo en la pantalla de ${preview.hostName}"

    GlassSurface(
        shape = RoundedCornerShape(18.dp),
        liquid = false,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
    ) {
        if (!preview.expanded) {
            Row(
                modifier = Modifier.clickable(onClick = onToggle).padding(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Image(
                    bitmap = preview.bitmap,
                    contentDescription = description,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier
                        .width(104.dp)
                        .aspectRatio(ratio)
                        .clip(RoundedCornerShape(10.dp)),
                )
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    LiveLabel(preview.hostName)
                    Text(
                        "Toca para ampliar",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                IconButton(onClick = onClose) {
                    Icon(Icons.Filled.Close, contentDescription = "Ocultar la vista previa")
                }
            }
        } else {
            Column {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(start = 14.dp, end = 4.dp, top = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(Modifier.weight(1f)) { LiveLabel(preview.hostName) }
                    TextButton(onClick = {
                        scale = 1f
                        offset = Offset.Zero
                        onToggle()
                    }) { Text("Reducir") }
                    IconButton(onClick = onClose) {
                        Icon(Icons.Filled.Close, contentDescription = "Ocultar la vista previa")
                    }
                }
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .aspectRatio(ratio)
                        .padding(start = 8.dp, end = 8.dp, bottom = 8.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .pointerInput(Unit) {
                            detectTransformGestures { _, pan, zoom, _ ->
                                scale = (scale * zoom).coerceIn(1f, 4f)
                                offset = if (scale > 1f) offset + pan else Offset.Zero
                            }
                        },
                ) {
                    Image(
                        bitmap = preview.bitmap,
                        contentDescription = description,
                        contentScale = ContentScale.Fit,
                        modifier = Modifier
                            .fillMaxSize()
                            .graphicsLayer {
                                scaleX = scale
                                scaleY = scale
                                translationX = offset.x
                                translationY = offset.y
                            },
                    )
                }
            }
        }
    }
}

/** «● Pantalla de antix», con el punto latiendo como un indicador en vivo. */
@Composable
private fun LiveLabel(hostName: String) {
    val transition = rememberInfiniteTransition(label = "live")
    val a by transition.animateFloat(0.35f, 1f, infiniteRepeatable(tween(900), RepeatMode.Reverse), label = "liveDot")
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            Modifier
                .size(8.dp)
                .alpha(a)
                .clip(CircleShape)
                .background(MaterialTheme.colorScheme.primary),
        )
        Spacer(Modifier.width(8.dp))
        Text(
            "Pantalla de $hostName",
            style = MaterialTheme.typography.titleSmall,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/** Tamaño en español de Colombia: 512 B, 1,5 KB, 3 MB. */
fun formatFileSize(bytes: Long): String {
    if (bytes < 1024) return "$bytes B"
    val units = listOf("KB", "MB", "GB")
    var value = bytes / 1024.0
    var unit = 0
    while (value >= 1024 && unit < units.lastIndex) {
        value /= 1024
        unit++
    }
    val digits = if (value < 10) 1 else 0
    val number = String.format(java.util.Locale.forLanguageTag("es-CO"), "%.${digits}f", value)
        .removeSuffix(",0")
    return "$number ${units[unit]}"
}

/** Icono de un adjunto según su clase. */
fun attachmentEmoji(kind: String): String = when (kind) {
    "image" -> "🖼️"
    "pdf" -> "📄"
    "audio" -> "🎵"
    "video" -> "🎬"
    "text" -> "📝"
    else -> "📎"
}
