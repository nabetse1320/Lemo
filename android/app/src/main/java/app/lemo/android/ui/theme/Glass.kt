package app.lemo.android.ui.theme

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

// «Cristal líquido» morado: un fondo de aurora (degradado con manchas de luz violeta, orquídea e
// índigo) y encima superficies translúcidas con un borde que brilla arriba y se apaga abajo, como
// el canto de un vidrio. Compose no difumina lo que hay detrás, así que el efecto sale de la
// transparencia sobre un fondo con color: por eso todas las pantallas dejan ver la aurora.

@Immutable
data class GlassTokens(
    val baseTop: Color,
    val baseBottom: Color,
    /** Manchas de luz del fondo: color y opacidad ya incluidos. */
    val glowA: Color,
    val glowB: Color,
    val glowC: Color,
    /** Relleno del cristal (arriba → abajo). */
    val fillTop: Color,
    val fillBottom: Color,
    /** Relleno más opaco para barras y la caja de escribir. */
    val strongTop: Color,
    val strongBottom: Color,
    /** Canto del cristal: brillo arriba, casi nada en medio, reflejo suave abajo. */
    val edgeTop: Color,
    val edgeMid: Color,
    val edgeBottom: Color,
    val shadow: Color,
    /** Degradado de los botones principales. */
    val accentStart: Color,
    val accentEnd: Color,
)

val DarkGlass = GlassTokens(
    baseTop = Color(0xFF120A26),
    baseBottom = Color(0xFF07040F),
    glowA = Color(0xFF7B3FF2).copy(alpha = 0.55f),
    glowB = Color(0xFFC23FD8).copy(alpha = 0.34f),
    glowC = Color(0xFF3B34C8).copy(alpha = 0.42f),
    fillTop = Color.White.copy(alpha = 0.105f),
    fillBottom = Color.White.copy(alpha = 0.04f),
    strongTop = Color(0xFF2A1B4D).copy(alpha = 0.78f),
    strongBottom = Color(0xFF1A1033).copy(alpha = 0.86f),
    edgeTop = Color.White.copy(alpha = 0.42f),
    edgeMid = Color.White.copy(alpha = 0.07f),
    edgeBottom = Color(0xFFD9C2FF).copy(alpha = 0.18f),
    shadow = Color(0xFF05010F),
    accentStart = Color(0xFF8B5CFF),
    accentEnd = Color(0xFFC04CEB),
)

val LightGlass = GlassTokens(
    baseTop = Color(0xFFF6F1FF),
    baseBottom = Color(0xFFEBE2FF),
    glowA = Color(0xFFB794FF).copy(alpha = 0.55f),
    glowB = Color(0xFFF2A6FF).copy(alpha = 0.42f),
    glowC = Color(0xFF9DA8FF).copy(alpha = 0.40f),
    fillTop = Color.White.copy(alpha = 0.66f),
    fillBottom = Color.White.copy(alpha = 0.40f),
    strongTop = Color.White.copy(alpha = 0.84f),
    strongBottom = Color(0xFFF7F2FF).copy(alpha = 0.90f),
    edgeTop = Color.White.copy(alpha = 0.95f),
    edgeMid = Color.White.copy(alpha = 0.35f),
    edgeBottom = Color(0xFFB79BFF).copy(alpha = 0.35f),
    shadow = Color(0xFF5B2BB8),
    accentStart = Color(0xFF7A45F0),
    accentEnd = Color(0xFFB342E0),
)

val LocalGlass = staticCompositionLocalOf { DarkGlass }

/** Fondo de aurora a pantalla completa: va detrás de todas las pantallas. */
@Composable
fun LiquidBackdrop(modifier: Modifier = Modifier) {
    val g = LocalGlass.current
    Canvas(modifier.fillMaxSize()) {
        drawRect(Brush.verticalGradient(listOf(g.baseTop, g.baseBottom)))
        val w = size.width
        val h = size.height
        val r = maxOf(w, h)
        drawRect(Brush.radialGradient(listOf(g.glowA, Color.Transparent), center = Offset(w * 0.08f, h * 0.04f), radius = r * 0.62f))
        drawRect(Brush.radialGradient(listOf(g.glowB, Color.Transparent), center = Offset(w * 1.02f, h * 0.42f), radius = r * 0.5f))
        drawRect(Brush.radialGradient(listOf(g.glowC, Color.Transparent), center = Offset(w * 0.18f, h * 1.0f), radius = r * 0.58f))
    }
}

/**
 * Cristal: relleno translúcido en degradado, canto brillante y una veta de luz en la parte de arriba.
 * `strong` = más opaco (barras, caja de escribir), para leer bien sobre contenido que pasa por debajo.
 */
fun Modifier.glass(shape: Shape, strong: Boolean = false, elevation: Dp = 0.dp, tint: Color? = null): Modifier =
    composed {
        // Android 13+: cristal líquido de verdad (dobla lo que hay detrás). Si no, el esmerilado de abajo.
        if (liquidActive()) return@composed this.liquidGlass(shape, liquidLook(strong, tint)).clip(shape)
        val g = LocalGlass.current
        val top = if (strong) g.strongTop else g.fillTop
        val bottom = if (strong) g.strongBottom else g.fillBottom
        val fill = if (tint == null) {
            Brush.verticalGradient(listOf(top, bottom))
        } else {
            Brush.verticalGradient(listOf(tint.copy(alpha = tint.alpha * 0.55f).compositeOver(top), tint.copy(alpha = tint.alpha * 0.30f).compositeOver(bottom)))
        }
        this
            .then(if (elevation > 0.dp) Modifier.shadow(elevation, shape, clip = false, ambientColor = g.shadow, spotColor = g.shadow) else Modifier)
            .clip(shape)
            .background(fill)
            .drawBehind {
                // Veta de luz: un brillo suave en el tercio de arriba (detrás del contenido).
                drawRect(
                    Brush.verticalGradient(
                        0f to Color.White.copy(alpha = 0.10f),
                        0.35f to Color.Transparent,
                    ),
                )
            }
            .border(glassEdge(g), shape)
    }

private fun Color.compositeOver(background: Color): Color {
    val a = alpha + background.alpha * (1f - alpha)
    if (a == 0f) return Color.Transparent
    return Color(
        red = (red * alpha + background.red * background.alpha * (1f - alpha)) / a,
        green = (green * alpha + background.green * background.alpha * (1f - alpha)) / a,
        blue = (blue * alpha + background.blue * background.alpha * (1f - alpha)) / a,
        alpha = a,
    )
}

fun glassEdge(g: GlassTokens, width: Dp = 1.dp): BorderStroke =
    BorderStroke(width, Brush.verticalGradient(0f to g.edgeTop, 0.45f to g.edgeMid, 1f to g.edgeBottom))

/** Degradado de acento (violeta → orquídea) para botones y burbujas propias. */
@Composable
fun accentBrush(): Brush {
    val g = LocalGlass.current
    return Brush.linearGradient(listOf(g.accentStart, g.accentEnd))
}

/**
 * Como Surface, pero de cristal: mismo uso (onClick opcional, shape, contentColor) y el relleno, el
 * canto y la sombra los pone [glass]. `tint` tiñe el cristal (avisos, peticiones de ayuda).
 */
@Composable
fun GlassSurface(
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
    enabled: Boolean = true,
    shape: Shape = RoundedCornerShape(22.dp),
    tint: Color? = null,
    strong: Boolean = false,
    elevation: Dp = 0.dp,
    contentColor: Color = MaterialTheme.colorScheme.onSurface,
    content: @Composable () -> Unit,
) {
    val glassModifier = modifier.glass(shape, strong, elevation, tint)
    if (onClick != null) {
        Surface(onClick = onClick, enabled = enabled, shape = shape, color = Color.Transparent, contentColor = contentColor, modifier = glassModifier, content = content)
    } else {
        Surface(shape = shape, color = Color.Transparent, contentColor = contentColor, modifier = glassModifier, content = content)
    }
}

/** Relleno de acento (degradado + canto de cristal) para botones redondos o píldoras. */
fun Modifier.accentFill(shape: Shape, enabled: Boolean = true): Modifier = composed {
    val g = LocalGlass.current
    if (!enabled) {
        this.clip(shape).background(Brush.verticalGradient(listOf(g.fillTop, g.fillBottom))).border(glassEdge(g), shape)
    } else {
        this
            .shadow(10.dp, shape, clip = false, ambientColor = g.accentStart, spotColor = g.accentEnd)
            .clip(shape)
            .background(Brush.linearGradient(listOf(g.accentStart, g.accentEnd)))
            .drawBehind {
                drawRect(Brush.verticalGradient(0f to Color.White.copy(alpha = 0.22f), 0.5f to Color.Transparent))
            }
            .border(glassEdge(g), shape)
    }
}

/** Botón píldora con degradado de acento (p. ej. «Nueva conversación»). */
@Composable
fun AccentPill(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: (@Composable () -> Unit)? = null,
) {
    val shape = RoundedCornerShape(50)
    Surface(onClick = onClick, shape = shape, color = Color.Transparent, contentColor = Color.White, modifier = modifier.accentFill(shape)) {
        androidx.compose.foundation.layout.Row(
            Modifier.padding(horizontal = 22.dp, vertical = 16.dp),
            verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
        ) {
            if (icon != null) {
                icon()
                androidx.compose.foundation.layout.Spacer(Modifier.width(10.dp))
            }
            androidx.compose.material3.Text(text, style = MaterialTheme.typography.labelLarge)
        }
    }
}
