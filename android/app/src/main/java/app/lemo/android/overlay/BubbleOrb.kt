package app.lemo.android.overlay

import android.content.Context
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.shadow
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.lerp
import app.lemo.android.protocol.LEMO_COLOR
import app.lemo.android.ui.LemoAvatar
import app.lemo.android.ui.LocalLook
import app.lemo.android.ui.Look
import app.lemo.android.ui.botColor
import app.lemo.android.ui.theme.LemoColors
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Tamaño de la burbuja en dp. Se elige en los ajustes de Lemo flotante y cambia al momento. */
object BubbleSize {
    val RANGE = 40..84
    private const val DEFAULT = 60
    private const val PREFS = "lemo_prefs"
    private const val KEY = "bubble_size"

    private val _dp = MutableStateFlow(DEFAULT)
    val dp: StateFlow<Int> = _dp.asStateFlow()

    fun load(context: Context) {
        _dp.value = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getInt(KEY, DEFAULT).coerceIn(RANGE)
    }

    fun set(context: Context, dp: Int) {
        _dp.value = dp.coerceIn(RANGE)
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putInt(KEY, _dp.value).apply()
    }
}

private val WorkingTop = Color(0xFFFF6B6B)
private val WorkingBottom = Color(0xFFFF2D46)

/** Los colores de la esfera, de la luz a la sombra, y los de su canto. */
private class OrbColors(val light: Color, val middle: Color, val deep: Color, val rimTop: Color, val rimBottom: Color)

private val LemoOrb = OrbColors(Color(0xFFB79BFF), LemoColors.AccentDeep, Color(0xFF4A1FB0), Color(0xFFE6D9FF), Color(0xFFE08BFF))

private fun orbOf(look: Look): OrbColors {
    if (look.color == LEMO_COLOR) return LemoOrb
    val c = botColor(look.color)
    return OrbColors(lerp(c, Color.White, 0.38f), lerp(c, Color.Black, 0.12f), lerp(c, Color.Black, 0.52f), lerp(c, Color.White, 0.76f), lerp(c, Color.White, 0.45f))
}

/** La burbuja: Lemo, o el bot con el que se habla, dentro de su esfera. La usan Lemo flotante y la muestra de sus ajustes. */
@Composable
fun BubbleOrb(
    size: Dp,
    modifier: Modifier = Modifier,
    busy: Boolean = false,
    working: Boolean = false,
    description: String? = null,
    content: @Composable BoxScope.() -> Unit = {},
) {
    val look = LocalLook.current
    val colors = remember(look) { orbOf(look) }
    Box(Modifier.size(size).bubbleOrb(working, colors).then(modifier), contentAlignment = Alignment.Center) {
        LemoAvatar(size = size * 0.75f, busy = busy, description = description, onOrb = true)
        content()
    }
}

/**
 * Fondo de la burbuja flotante: una esfera de cristal, con la luz arriba a la izquierda. Es igual en claro y en oscuro, porque flota sobre otras apps.
 * Con [working] (Lemo está usando el teléfono), el canto es un aro rojo.
 */
private fun Modifier.bubbleOrb(working: Boolean, colors: OrbColors): Modifier = this
    // Hasta 5 dp: la ventana de la burbuja deja 6 alrededor y una sombra mayor se vería cortada.
    .shadow(5.dp, CircleShape, ambientColor = colors.middle, spotColor = colors.middle)
    .drawWithCache {
        val r = size.minDimension / 2f
        val center = Offset(size.width / 2f, size.height / 2f)
        val body = Brush.radialGradient(
            0f to colors.light,
            0.5f to colors.middle,
            1f to colors.deep,
            center = Offset(size.width * 0.32f, size.height * 0.2f),
            radius = size.minDimension * 0.95f,
        )
        val shineCenter = Offset(center.x, center.y - r * 0.6f)
        val shine = Brush.radialGradient(listOf(Color.White.copy(alpha = 0.36f), Color.Transparent), shineCenter, r * 0.6f)
        val rimWidth = (if (working) 3.dp else 1.8.dp).toPx()
        val rim = if (working) {
            Brush.verticalGradient(listOf(WorkingTop, WorkingBottom))
        } else {
            Brush.verticalGradient(listOf(colors.rimTop, colors.light.copy(alpha = 0.5f), colors.rimBottom))
        }
        onDrawBehind {
            drawCircle(body, r, center)
            drawCircle(shine, r * 0.6f, shineCenter)
            drawCircle(rim, r - rimWidth / 2f, center, style = Stroke(rimWidth))
        }
    }
