package app.lemo.android.ui

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

/** Colores de lo que va en línea y qué hacer al tocar un enlace (`direct`: se ve la dirección). */
private data class InlineLook(val code: Color, val link: Color, val onLink: (url: String, direct: Boolean) -> Unit)

/** Una respuesta de Lemo con formato. Se puede seleccionar; los enlaces raros piden confirmación. */
@Composable
fun MarkdownText(text: String, modifier: Modifier = Modifier) {
    val cache = remember { MarkdownCache() }
    val blocks = remember(text) { cache.parse(text) }
    val context = LocalContext.current
    var asking by remember { mutableStateOf<String?>(null) }
    val code = MaterialTheme.colorScheme.surfaceVariant
    val link = MaterialTheme.colorScheme.primary
    // Estable: los enlaces guardados en el texto ya pintado la siguen usando.
    val onLink = remember(context) { { url: String, direct: Boolean -> if (direct) openLink(context, url) else asking = url } }
    val look = remember(code, link, onLink) { InlineLook(code, link, onLink) }
    Column(modifier) {
        SelectionContainer {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                blocks.forEach { Block(it, look, depth = 0) }
            }
        }
        asking?.let { url -> LinkPrompt(url, onClose = { asking = null }) }
    }
}

@Composable
private fun Block(block: MdBlock, look: InlineLook, depth: Int) {
    val body = MaterialTheme.typography.bodyLarge
    when (block) {
        is MdBlock.Paragraph -> InlineText(block.content, look, body)
        is MdBlock.Heading -> {
            // Es un chat: títulos sobrios.
            val size = when (block.level) {
                1 -> 20.sp
                2 -> 18.sp
                else -> body.fontSize
            }
            InlineText(
                block.content,
                look,
                body.copy(fontSize = size, lineHeight = size * 1.3f, fontWeight = FontWeight.Bold),
                Modifier.padding(top = 4.dp).semantics { heading() },
            )
        }
        is MdBlock.Items -> Items(block, look, depth)
        is MdBlock.Quote -> {
            val bar = MaterialTheme.colorScheme.outline
            Column(
                Modifier
                    .drawBehind { drawLine(bar, Offset(2.dp.toPx(), 0f), Offset(2.dp.toPx(), size.height), 3.dp.toPx()) }
                    .padding(start = 14.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                block.blocks.forEach { Block(it, look, depth) }
            }
        }
        is MdBlock.CodeBlock -> Code(block)
        is MdBlock.Table -> Table(block, look)
        MdBlock.Rule -> HorizontalDivider(Modifier.padding(vertical = 4.dp))
    }
}

@Composable
private fun InlineText(
    content: List<MdInline>,
    look: InlineLook,
    style: TextStyle,
    modifier: Modifier = Modifier,
    align: TextAlign = TextAlign.Start,
) {
    val annotated = remember(content, look) { annotate(content, look) }
    Text(annotated, style = style, color = MaterialTheme.colorScheme.onSurface, textAlign = align, modifier = modifier)
}

private fun annotate(content: List<MdInline>, look: InlineLook): AnnotatedString = buildAnnotatedString {
    fun add(nodes: List<MdInline>) {
        for (node in nodes) {
            when (node) {
                is MdInline.Text -> append(node.text)
                is MdInline.Bold -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { add(node.children) }
                is MdInline.Italic -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { add(node.children) }
                is MdInline.Strike -> withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) { add(node.children) }
                is MdInline.Code -> withStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = look.code)) {
                    append(node.text)
                }
                is MdInline.Link -> {
                    val direct = !node.image && plainText(node.children) == node.url
                    val styles = TextLinkStyles(SpanStyle(color = look.link, textDecoration = TextDecoration.Underline))
                    withLink(LinkAnnotation.Clickable(node.url, styles) { look.onLink(node.url, direct) }) {
                        if (node.image) append("🖼 ")
                        add(node.children)
                    }
                }
            }
        }
    }
    add(content)
}

@Composable
private fun Items(list: MdBlock.Items, look: InlineLook, depth: Int) {
    val style = MaterialTheme.typography.bodyLarge
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        list.items.forEachIndexed { i, item ->
            Row {
                val marker = when {
                    item.checked == true -> "☑"
                    item.checked == false -> "☐"
                    list.ordered -> "${list.start + i}."
                    depth == 0 -> "•"
                    else -> "◦"
                }
                val spoken = item.checked?.let { if (it) "Hecho" else "Pendiente" }
                Text(
                    marker,
                    style = style,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier
                        .widthIn(min = 22.dp)
                        .padding(end = 6.dp)
                        .then(if (spoken != null) Modifier.semantics { contentDescription = spoken } else Modifier),
                )
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    item.blocks.forEach { Block(it, look, depth + 1) }
                }
            }
        }
    }
}

/** Una línea más larga que esto se parte en vez de desplazarse (Compose no admite anchos enormes). */
private const val MAX_SCROLL_LINE = 1_000

@Composable
private fun Code(block: MdBlock.CodeBlock) {
    val context = LocalContext.current
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(2_000)
            copied = false
        }
    }
    val wrap = remember(block.code) { block.code.lineSequence().any { it.length > MAX_SCROLL_LINE } }
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column {
            DisableSelection {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        block.language,
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(start = 12.dp),
                    )
                    Spacer(Modifier.weight(1f))
                    TextButton(
                        onClick = { copied = copy(context, block.code) },
                        modifier = Modifier.semantics { contentDescription = if (copied) "Código copiado" else "Copiar el código" },
                    ) { Text(if (copied) "Copiado" else "Copiar") }
                }
            }
            Box(
                (if (wrap) Modifier else Modifier.horizontalScroll(rememberScrollState()))
                    .padding(start = 12.dp, end = 12.dp, bottom = 12.dp),
            ) {
                Text(
                    block.code,
                    style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
                    color = MaterialTheme.colorScheme.onSurface,
                    softWrap = wrap,
                )
            }
        }
    }
}

/** Cada columna, al ancho de su celda más larga (con tope); si no caben, la tabla se desplaza. */
@Composable
private fun Table(table: MdBlock.Table, look: InlineLook) {
    val columns = table.header.size
    val line = MaterialTheme.colorScheme.outline.copy(alpha = 0.5f)
    val style = MaterialTheme.typography.bodyMedium
    Box(Modifier.horizontalScroll(rememberScrollState())) {
        Layout(
            content = {
                (listOf(table.header) + table.rows).forEachIndexed { r, row ->
                    row.forEachIndexed { c, cell ->
                        InlineText(
                            cell,
                            look,
                            if (r == 0) style.copy(fontWeight = FontWeight.Bold) else style,
                            Modifier
                                .drawBehind { drawLine(line, Offset(0f, size.height), Offset(size.width, size.height), 1.dp.toPx()) }
                                .padding(horizontal = 8.dp, vertical = 6.dp),
                            align = when (table.align[c]) {
                                MdAlign.CENTER -> TextAlign.Center
                                MdAlign.END -> TextAlign.End
                                MdAlign.START -> TextAlign.Start
                            },
                        )
                    }
                }
            },
        ) { cells, _ ->
            val widest = 240.dp.roundToPx()
            val widths = IntArray(columns)
            cells.forEachIndexed { i, cell ->
                widths[i % columns] = maxOf(widths[i % columns], minOf(cell.maxIntrinsicWidth(Constraints.Infinity), widest))
            }
            val heights = IntArray(cells.size / columns)
            cells.forEachIndexed { i, cell ->
                heights[i / columns] = maxOf(heights[i / columns], cell.minIntrinsicHeight(widths[i % columns]))
            }
            val placed = cells.mapIndexed { i, cell -> cell.measure(Constraints.fixed(widths[i % columns], heights[i / columns])) }
            layout(widths.sum(), heights.sum()) {
                var y = 0
                var x = 0
                placed.forEachIndexed { i, cell ->
                    cell.placeRelative(x, y)
                    x += widths[i % columns]
                    if (i % columns == columns - 1) {
                        x = 0
                        y += heights[i / columns]
                    }
                }
            }
        }
    }
}

/**
 * La dirección completa antes de abrirla. En la app, un diálogo; en Lemo flotante (una ventana sin
 * actividad, donde no se pueden abrir diálogos), una tarjeta bajo el mensaje.
 */
@Composable
private fun LinkPrompt(url: String, onClose: () -> Unit) {
    val context = LocalContext.current
    val address: @Composable () -> Unit = {
        SelectionContainer {
            Text(
                url,
                style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
                modifier = Modifier.heightIn(max = 200.dp).verticalScroll(rememberScrollState()),
            )
        }
    }
    val openButton: @Composable () -> Unit = { TextButton(onClick = { onClose(); openLink(context, url) }) { Text("Abrir") } }
    val otherButtons: @Composable () -> Unit = {
        TextButton(onClick = { copy(context, url); onClose() }) { Text("Copiar") }
        TextButton(onClick = onClose) { Text("Cancelar") }
    }
    if (remember(context) { isInActivity(context) }) {
        AlertDialog(
            onDismissRequest = onClose,
            title = { Text("¿Abrir este enlace?") },
            text = address,
            confirmButton = openButton,
            dismissButton = { Row { otherButtons() } },
        )
    } else {
        Surface(
            shape = RoundedCornerShape(12.dp),
            color = MaterialTheme.colorScheme.surfaceVariant,
            modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
        ) {
            Column(Modifier.padding(start = 12.dp, end = 12.dp, top = 10.dp)) {
                Text("¿Abrir este enlace?", style = MaterialTheme.typography.titleSmall)
                address()
                Row { openButton(); otherButtons() }
            }
        }
    }
}

private fun isInActivity(context: Context): Boolean =
    generateSequence(context) { (it as? ContextWrapper)?.baseContext }.any { it is Activity }

private fun openLink(context: Context, url: String) {
    if (!isAllowedLink(url)) return
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url).normalizeScheme())
        .addCategory(Intent.CATEGORY_BROWSABLE)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try {
        context.startActivity(intent)
    } catch (e: ActivityNotFoundException) {
        Toast.makeText(context.applicationContext, "No hay ninguna app para abrir este enlace.", Toast.LENGTH_SHORT).show()
    } catch (e: SecurityException) {
        Toast.makeText(context.applicationContext, "No pude abrir este enlace.", Toast.LENGTH_SHORT).show()
    }
}

/** false si el portapapeles no lo admite (demasiado grande). */
private fun copy(context: Context, text: String): Boolean = try {
    context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Lemo", text))
    true
} catch (e: RuntimeException) {
    Toast.makeText(context.applicationContext, "No se pudo copiar: es demasiado largo.", Toast.LENGTH_SHORT).show()
    false
}
