@file:OptIn(ExperimentalFoundationApi::class)

package app.lemo.android.ui

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.GenericShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.DateRange
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.lemo.android.protocol.facePalette
import app.lemo.android.ui.theme.accentBrush
import app.lemo.android.ui.theme.glass

// Piezas del inicio: el escenario de Lemo, su equipo de bots y la barra de abajo.

/** El personaje flota un poco, como en el escritorio. */
@Composable
internal fun Modifier.bobbing(amount: Dp = 5.dp): Modifier {
    val bob by rememberInfiniteTransition(label = "flota").animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(1900, easing = FastOutSlowInEasing), RepeatMode.Reverse),
        label = "flota",
    )
    return graphicsLayer { translationY = -bob * amount.toPx() }
}

/** De noche y con luz del color de quien sale, como la pantalla de su cara. Es igual en claro y en oscuro. */
@Composable
internal fun Modifier.stage(look: Look, shape: Shape, light: Offset = Offset(0.8f, 0.75f)): Modifier {
    val p = remember(look) { facePalette(look.color) }
    return clip(shape).drawWithCache {
        val tint = botColor(p.tint)
        val base = Brush.linearGradient(listOf(lerp(botColor(p.screenTop), tint, 0.24f), botColor(p.screenTop), botColor(p.screenBottom)))
        val glow = Brush.radialGradient(listOf(tint.copy(alpha = 0.6f), Color.Transparent), Offset(size.width * light.x, size.height * light.y), size.maxDimension * 0.5f)
        val step = 14.dp.toPx()
        val dot = 0.9.dp.toPx()
        onDrawBehind {
            drawRect(base)
            drawRect(glow)
            var y = step
            while (y < size.height) {
                var x = step
                while (x < size.width) {
                    drawCircle(Color.White.copy(alpha = 0.055f), dot, Offset(x, y))
                    x += step
                }
                y += step
            }
        }
    }
}

/** Bocadillo con el pico a la derecha, hacia quien habla. */
private val SpeechShape = GenericShape { size, _ ->
    val tail = size.height.coerceAtMost(size.width) * 0.16f
    val r = CornerRadius(size.height.coerceAtMost(size.width) * 0.26f)
    addRoundRect(RoundRect(Rect(0f, 0f, size.width - tail, size.height), r))
    moveTo(size.width - tail - 1f, size.height * 0.52f)
    lineTo(size.width, size.height * 0.74f)
    lineTo(size.width - tail - 1f, size.height * 0.80f)
    close()
}

/** Lemo en su escenario, con lo último de la conversación principal en su bocadillo. */
@Composable
internal fun MainStage(title: String, time: String, says: String, waiting: Boolean, working: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val shape = MaterialTheme.shapes.extraLarge
    Box(
        modifier
            .fillMaxWidth()
            .height(186.dp)
            .stage(LEMO_LOOK, shape)
            .clickable(onClickLabel = "Abrir la conversación con Lemo", onClick = onClick),
    ) {
        LemoAvatar(
            size = 148.dp,
            look = LEMO_LOOK,
            busy = working,
            modifier = Modifier.align(Alignment.BottomEnd).offset(x = (-6).dp, y = 14.dp).bobbing(),
        )
        Column(Modifier.align(Alignment.CenterStart).padding(start = 18.dp).fillMaxWidth(0.58f), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(title, style = MaterialTheme.typography.titleLarge, color = Color.White, maxLines = 1)
                if (time.isNotEmpty()) {
                    Spacer(Modifier.width(8.dp))
                    Text(time, style = MaterialTheme.typography.labelMedium, color = Color.White.copy(alpha = 0.7f), maxLines = 1)
                }
            }
            Box(
                Modifier
                    .clip(SpeechShape)
                    .background(if (waiting) Color(0xFFFFE3A6) else Color.White.copy(alpha = 0.94f))
                    .padding(start = 14.dp, end = 26.dp, top = 11.dp, bottom = 11.dp),
            ) {
                Text(
                    says,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.Medium,
                    color = Color(0xFF1B1430),
                    maxLines = 4,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** El fondo de la ficha de un bot: su color, suave. */
@Composable
private fun botTile(color: String): Brush {
    val c = botColor(color)
    val to = if (isSystemInDarkTheme()) Color(0xFF14111D) else Color.White
    val (top, bottom) = if (isSystemInDarkTheme()) 0.58f to 0.80f else 0.66f to 0.86f
    return Brush.verticalGradient(listOf(lerp(c, to, top), lerp(c, to, bottom)))
}

/** Un bot del equipo: su cara, su nombre y en qué anda. Mantenerlo pulsado abre su menú. */
@Composable
internal fun BotCard(
    name: String,
    look: Look,
    status: String,
    statusColor: Color,
    waiting: Boolean,
    working: Boolean,
    onClick: () -> Unit,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
    modifier: Modifier = Modifier,
) = CrewCard(Modifier.width(132.dp).then(modifier), botTile(look.color), "bot", onClick, onEdit, onDelete) {
    Box(Modifier.fillMaxWidth()) {
        LemoAvatar(78.dp, look = look, busy = working, modifier = Modifier.align(Alignment.Center))
        if (waiting) Badge("!", Modifier.align(Alignment.TopEnd))
    }
    Spacer(Modifier.height(6.dp))
    Text(name, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
    if (working) TypingDots(Modifier.height(32.dp).padding(top = 7.dp))
    else Text(status, style = MaterialTheme.typography.labelMedium, color = statusColor, minLines = 2, maxLines = 2, overflow = TextOverflow.Ellipsis)
}

/** Un grupo: las caras de los suyos y lo último que se dijo. */
@Composable
internal fun GroupCard(
    name: String,
    looks: List<Look>,
    status: String,
    statusColor: Color,
    waiting: Boolean,
    onClick: () -> Unit,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
    modifier: Modifier = Modifier,
) = CrewCard(Modifier.width(212.dp).then(modifier), Brush.horizontalGradient(looks.map { it.color }.ifEmpty { listOf("#7c3aed") }.let { if (it.size == 1) it + it else it }.map { groupTone(it) }), "grupo", onClick, onEdit, onDelete) {
    Box(Modifier.fillMaxWidth()) {
        Faces(looks.take(5), 46.dp)
        if (waiting) Badge("!", Modifier.align(Alignment.TopEnd))
    }
    Spacer(Modifier.height(6.dp))
    Text(name, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
    Text(status, style = MaterialTheme.typography.labelMedium, color = statusColor, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

@Composable
private fun groupTone(color: String): Color =
    if (isSystemInDarkTheme()) lerp(botColor(color), Color(0xFF14111D), 0.72f) else lerp(botColor(color), Color.White, 0.80f)

@Composable
private fun Badge(text: String, modifier: Modifier) =
    Box(modifier.size(22.dp).background(MaterialTheme.colorScheme.tertiary, CircleShape), contentAlignment = Alignment.Center) {
        Text(text, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Black, color = MaterialTheme.colorScheme.onTertiary)
    }

@Composable
private fun CrewCard(
    modifier: Modifier,
    fill: Brush,
    noun: String,
    onClick: () -> Unit,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
    content: @Composable ColumnScope.() -> Unit,
) {
    var menuOpen by remember { mutableStateOf(false) }
    val haptics = LocalHapticFeedback.current
    Box(modifier) {
        Column(
            Modifier
                .fillMaxWidth()
                .clip(MaterialTheme.shapes.large)
                .background(fill)
                .combinedClickable(
                    onClick = onClick,
                    onLongClick = {
                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                        menuOpen = true
                    },
                    onLongClickLabel = "Opciones",
                )
                .padding(start = 13.dp, end = 13.dp, top = 12.dp, bottom = 12.dp),
            content = content,
        )
        LemoMenu(menuOpen, onDismiss = { menuOpen = false }) {
            MenuItem("Editar $noun", Icons.Filled.Edit) { menuOpen = false; onEdit() }
            MenuItem("Borrar $noun", Icons.Filled.Delete) { menuOpen = false; onDelete() }
        }
    }
}

/** El hueco para uno más, al final de la fila. */
@Composable
internal fun NewTile(text: String, width: Dp, height: Dp, onClick: () -> Unit) {
    val line = MaterialTheme.colorScheme.outline
    Column(
        Modifier
            .size(width, height)
            .clip(MaterialTheme.shapes.large)
            .clickable(role = Role.Button, onClick = onClick)
            .drawBehind {
                val w = 1.6.dp.toPx()
                drawRoundRect(
                    line.copy(alpha = 0.7f),
                    Offset(w, w),
                    androidx.compose.ui.geometry.Size(size.width - 2 * w, size.height - 2 * w),
                    CornerRadius(25.dp.toPx()),
                    style = Stroke(w, pathEffect = PathEffect.dashPathEffect(floatArrayOf(7.dp.toPx(), 6.dp.toPx()))),
                )
            }
            .padding(10.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterVertically),
    ) {
        Icon(Icons.Filled.Add, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
        Text(text, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary, textAlign = TextAlign.Center)
    }
}

/** Sin bots todavía: quiénes podrían ser. */
@Composable
internal fun FirstBot(onNew: () -> Unit, modifier: Modifier = Modifier) {
    Surface(onClick = onNew, shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.primaryContainer, contentColor = MaterialTheme.colorScheme.onPrimaryContainer, modifier = modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp)) {
            Faces(listOf(Look("chef", "#ca8a04"), Look("gafas", "#3b82f6"), Look("brote", "#16a34a"), Look("sombrero", "#0d9488")), 54.dp)
            Spacer(Modifier.height(10.dp))
            Text("Crea tu primer bot", style = MaterialTheme.typography.titleMedium)
            Text("Cada uno se dedica a una cosa, con su cara, su color y su propia conversación. También puedes pedírselo a Lemo.", style = MaterialTheme.typography.bodyMedium)
        }
    }
}

/** Barra de abajo, al alcance del pulgar: tareas, conversación nueva y la pantalla del portátil. */
@Composable
internal fun Dock(onTasks: () -> Unit, onNew: () -> Unit, onScreen: () -> Unit, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(34.dp)
    Row(
        modifier.widthIn(max = 420.dp).fillMaxWidth().glass(shape, strong = true, elevation = 10.dp).padding(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        DockItem(Icons.Filled.DateRange, "Tareas", onTasks, Modifier.weight(1f))
        Row(
            Modifier
                .clip(RoundedCornerShape(26.dp))
                .background(accentBrush())
                .clickable(role = Role.Button, onClick = onNew)
                .semantics(mergeDescendants = true) { contentDescription = "Nueva conversación" }
                .heightIn(min = 52.dp)
                .padding(start = 18.dp, end = 22.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Filled.Add, contentDescription = null, tint = Color.White)
            Spacer(Modifier.width(8.dp))
            Text("Nueva", style = MaterialTheme.typography.titleMedium, color = Color.White)
        }
        DockItem(LemoIcons.Screen, "Pantalla", onScreen, Modifier.weight(1f))
    }
}

@Composable
private fun DockItem(icon: ImageVector, text: String, onClick: () -> Unit, modifier: Modifier) {
    Column(
        modifier.clip(RoundedCornerShape(26.dp)).clickable(role = Role.Button, onClick = onClick).heightIn(min = 52.dp).padding(vertical = 5.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Icon(icon, contentDescription = null, modifier = Modifier.size(22.dp), tint = MaterialTheme.colorScheme.onSurface)
        Text(text, style = MaterialTheme.typography.labelMedium, maxLines = 1)
    }
}

private val LEADING_EMOJI = Regex("^([\\p{So}\\p{Sk}\\p{Cs}\\u2190-\\u2BFF][\\p{So}\\p{Sk}\\p{Cs}\\uFE0F\\u200D]*)\\s*")

/** «⏰ Copia» → «⏰» y «Copia»: el emoji va en su ficha. */
internal fun splitEmoji(title: String): Pair<String?, String> {
    val m = LEADING_EMOJI.find(title) ?: return null to title
    val rest = title.substring(m.range.last + 1)
    return if (rest.isBlank()) null to title else m.groupValues[1] to rest
}

/** «Buenos días», «Buenas tardes» o «Buenas noches». */
internal fun greeting(hour: Int): String = when (hour) {
    in 5..11 -> "Buenos días"
    in 12..18 -> "Buenas tardes"
    else -> "Buenas noches"
}
