package app.lemo.android.ui.theme

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.runtime.getValue
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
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
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

// El fondo es de un color claro o de noche, con luz del color de con quién se habla, y encima van las
// superficies de cristal: translúcidas, con un borde que brilla arriba y se apaga abajo.

@Immutable
data class GlassTokens(
    val dark: Boolean,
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
    /** Canto del cristal: aquí vive el morado (arriba violeta, abajo orquídea). */
    val edgeTop: Color,
    val edgeMid: Color,
    val edgeBottom: Color,
    val shadow: Color,
    /** Degradado de los botones principales y de la burbuja del usuario, y el color de la letra encima. */
    val accentStart: Color,
    val accentEnd: Color,
    val onAccent: Color,
)

/** El mismo color con el tono girado. */
private fun Color.turned(degrees: Float): Color {
    val hsv = FloatArray(3)
    android.graphics.Color.colorToHSV(toArgb(), hsv)
    return Color.hsv((hsv[0] + degrees + 360f) % 360f, hsv[1], hsv[2])
}

/** El cristal y el fondo para un color. */
internal fun glassOf(accent: Color, dark: Boolean, primary: Color): GlassTokens {
    // Un amarillo oscurecido para la letra blanca se queda en marrón: los claros van vivos y con letra oscura.
    val bright = contrast(accent, Color.White) < 3.1f
    val onFill = if (bright) Color(0xFF1B1430) else Color.White
    val fill = if (bright) accent else accent.readableOn(Color.White, Color.Black, 4.6f)
    val fillEnd = accent.turned(if (accent == LemoColors.AccentDeep) 32f else -7f).let { if (bright) it else it.readableOn(Color.White, Color.Black, 4.6f) }
    return if (dark) GlassTokens(
        dark = true,
        baseTop = lerp(Color(0xFF0F0C19), accent, 0.10f),
        baseBottom = Color(0xFF0B0912),
        glowA = accent.copy(alpha = 0.34f),
        glowB = fillEnd.copy(alpha = 0.20f),
        glowC = accent.copy(alpha = 0.10f),
        fillTop = lerp(Color.White, accent, 0.25f).copy(alpha = 0.10f),
        fillBottom = lerp(Color.White, accent, 0.25f).copy(alpha = 0.05f),
        strongTop = lerp(Color(0xFF1C1827), accent, 0.12f).copy(alpha = 0.86f),
        strongBottom = lerp(Color(0xFF15121F), accent, 0.08f).copy(alpha = 0.92f),
        edgeTop = primary.copy(alpha = 0.75f),
        edgeMid = primary.copy(alpha = 0.16f),
        edgeBottom = primary.copy(alpha = 0.38f),
        shadow = Color.Black,
        accentStart = fill,
        accentEnd = fillEnd,
        onAccent = onFill,
    ) else GlassTokens(
        dark = false,
        baseTop = lerp(Color(0xFFFBFAFD), accent, 0.12f),
        baseBottom = lerp(Color(0xFFFBFAFD), accent, 0.03f),
        glowA = accent.copy(alpha = 0.24f),
        glowB = fillEnd.copy(alpha = 0.12f),
        glowC = accent.copy(alpha = 0.08f),
        fillTop = Color.White.copy(alpha = 0.82f),
        fillBottom = Color.White.copy(alpha = 0.62f),
        strongTop = Color.White.copy(alpha = 0.90f),
        strongBottom = lerp(Color.White, accent, 0.04f).copy(alpha = 0.94f),
        edgeTop = accent.copy(alpha = 0.55f),
        edgeMid = accent.copy(alpha = 0.14f),
        edgeBottom = accent.copy(alpha = 0.32f),
        shadow = lerp(accent, Color(0xFF0D0A16), 0.6f),
        accentStart = fill,
        accentEnd = fillEnd,
        onAccent = onFill,
    )
}

val LocalGlass = staticCompositionLocalOf { glassOf(LemoColors.AccentDeep, dark = true, primary = LemoColors.Accent) }

/** Fondo a pantalla completa, detrás de todas: al cambiar de bot, la luz pasa de un color al otro. */
@Composable
fun LiquidBackdrop(modifier: Modifier = Modifier) {
    val g = LocalGlass.current
    val slow = tween<Color>(600)
    val base by animateColorAsState(g.baseTop, slow, label = "fondo")
    val bottom by animateColorAsState(g.baseBottom, slow, label = "fondo de abajo")
    val a by animateColorAsState(g.glowA, slow, label = "luz")
    val b by animateColorAsState(g.glowB, slow, label = "luz del lado")
    val c by animateColorAsState(g.glowC, slow, label = "luz de abajo")
    Canvas(modifier.fillMaxSize()) {
        drawRect(Brush.verticalGradient(listOf(base, bottom)))
        val w = size.width
        val h = size.height
        val r = maxOf(w, h)
        drawRect(Brush.radialGradient(listOf(a, Color.Transparent), center = Offset(w * 0.12f, -h * 0.04f), radius = r * 0.56f))
        drawRect(Brush.radialGradient(listOf(b, Color.Transparent), center = Offset(w * 1.05f, h * 0.22f), radius = r * 0.44f))
        drawRect(Brush.radialGradient(listOf(c, Color.Transparent), center = Offset(w * 0.18f, h * 1.0f), radius = r * 0.58f))
    }
}

/**
 * Cristal: relleno translúcido en degradado, canto brillante y una veta de luz en la parte de arriba.
 * `strong` = más opaco (barras, caja de escribir), para leer bien sobre contenido que pasa por debajo.
 */
fun Modifier.glass(shape: Shape, strong: Boolean = false, elevation: Dp = 0.dp, tint: Color? = null, bottomEdgeOnly: Boolean = false, liquid: Boolean = true): Modifier =
    composed {
        // Android 13+: cristal líquido de verdad (dobla lo que hay detrás). Si no, el esmerilado de abajo.
        if (liquid && liquidActive()) return@composed this.liquidGlass(shape, liquidLook(strong, tint).copy(bottomOnly = bottomEdgeOnly)).clip(shape)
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

fun glassEdge(g: GlassTokens, width: Dp = 1.5.dp): BorderStroke =
    BorderStroke(width, Brush.verticalGradient(0f to g.edgeTop, 0.45f to g.edgeMid, 1f to g.edgeBottom))

/** Degradado de acento, para botones principales y la burbuja del usuario. Encima, `onAccent`. */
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
    bottomEdgeOnly: Boolean = false,
    /** false: cristal esmerilado barato (para lo que va dentro de listas que otras piezas de cristal ven). */
    liquid: Boolean = true,
    content: @Composable () -> Unit,
) {
    val glassModifier = modifier.glass(shape, strong, elevation, tint, bottomEdgeOnly, liquid)
    if (onClick != null) {
        Surface(onClick = onClick, enabled = enabled, shape = shape, color = Color.Transparent, contentColor = contentColor, modifier = glassModifier, content = content)
    } else {
        Surface(shape = shape, color = Color.Transparent, contentColor = contentColor, modifier = glassModifier, content = content)
    }
}

/** Botón principal: lleno del color de con quién se habla. Apagado, solo cristal. */
fun Modifier.accentFill(shape: Shape, enabled: Boolean = true): Modifier = composed {
    val g = LocalGlass.current
    if (enabled) this.clip(shape).background(accentBrush())
    else this.clip(shape).background(Brush.verticalGradient(listOf(g.fillTop, g.fillBottom))).border(glassEdge(g, 1.dp), shape)
}
