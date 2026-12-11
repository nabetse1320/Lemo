package app.lemo.android.ui

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.keyframes
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

private val CaseTop = Color(0xFFF8F5FE)
private val CaseBottom = Color(0xFFCBC2DE)
private val CaseStroke = Color(0xFFAEA4C6)
private val ScreenTop = Color(0xFF1F1442)
private val ScreenBottom = Color(0xFF0B0620)
private val Glow = Color(0xFFB98CFF)
private val GlowSoft = Color(0xFFE2C8FF)
private val Ear = Color(0xFFBBB1D2)
private val Stem = Color(0xFF9488AE)

/**
 * La cabeza de Lemo, el mismo personaje del escritorio (src/renderer/character.ts), dibujada en un
 * lienzo de 160×160 escalado. Parpadea de vez en cuando; con [busy] la antena brilla y los ojos
 * miran de lado a lado.
 */
@Composable
fun LemoAvatar(
    size: Dp,
    modifier: Modifier = Modifier,
    busy: Boolean = false,
    description: String? = null,
) {
    val transition = rememberInfiniteTransition(label = "lemo")
    val blink by transition.animateFloat(
        initialValue = 1f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            keyframes {
                durationMillis = 4200
                1f at 3800
                0.1f at 3900
                1f at 4000
            },
        ),
        label = "blink",
    )
    val glow by transition.animateFloat(
        initialValue = 0.25f,
        targetValue = if (busy) 0.75f else 0.35f,
        animationSpec = infiniteRepeatable(tween(if (busy) 600 else 1800, easing = FastOutSlowInEasing), RepeatMode.Reverse),
        label = "glow",
    )
    val look by transition.animateFloat(
        initialValue = -1f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(1400, easing = LinearEasing), RepeatMode.Reverse),
        label = "look",
    )
    val gaze = if (busy) look * 3.5f else 0f

    Canvas(
        modifier = modifier
            .size(size)
            .then(if (description != null) Modifier.semantics { contentDescription = description } else Modifier),
    ) {
        val s = this.size.minDimension / 144f
        // Contenido entre x 8..152 e y 0..124 del lienzo original: lo centramos.
        translate(left = (this.size.width - 144f * s) / 2f - 8f * s, top = (this.size.height - 124f * s) / 2f) {
            scale(s, pivot = Offset.Zero) { drawHead(blink, glow, gaze) }
        }
    }
}

private fun DrawScope.drawHead(blink: Float, glow: Float, gaze: Float) {
    // Antena.
    drawLine(Stem, Offset(80f, 30f), Offset(80f, 15f), strokeWidth = 3.2f, cap = StrokeCap.Round)
    drawCircle(Glow.copy(alpha = glow), radius = 7f, center = Offset(80f, 11f))
    drawCircle(GlowSoft, radius = 4.4f, center = Offset(80f, 11f))
    drawCircle(Color.White.copy(alpha = 0.9f), radius = 1.4f, center = Offset(78.5f, 9.5f))
    // Orejas.
    drawRoundRect(Ear, Offset(10f, 60f), Size(10f, 26f), CornerRadius(4f))
    drawRoundRect(Ear, Offset(140f, 60f), Size(10f, 26f), CornerRadius(4f))
    // Carcasa.
    val case = Brush.verticalGradient(listOf(CaseTop, CaseBottom), startY = 28f, endY = 122f)
    drawRoundRect(case, Offset(16f, 28f), Size(128f, 94f), CornerRadius(20f))
    drawRoundRect(CaseStroke, Offset(16f, 28f), Size(128f, 94f), CornerRadius(20f), style = Stroke(1.2f))
    drawRoundRect(Color.White.copy(alpha = 0.75f), Offset(26f, 31.5f), Size(64f, 4f), CornerRadius(2f))
    // Pantalla.
    val screen = Brush.verticalGradient(listOf(ScreenTop, ScreenBottom), startY = 40f, endY = 110f)
    drawRoundRect(screen, Offset(28f, 40f), Size(104f, 70f), CornerRadius(11f))
    // Mejillas.
    drawRoundRect(Glow.copy(alpha = 0.35f), Offset(35f, 89f), Size(13f, 4f), CornerRadius(2f))
    drawRoundRect(Glow.copy(alpha = 0.35f), Offset(112f, 89f), Size(13f, 4f), CornerRadius(2f))
    // Ojos (con parpadeo: se aplastan hacia su centro).
    for (x in listOf(47f, 97f)) {
        val h = 22f * blink
        val top = 59f + (22f - h) / 2f
        drawRoundRect(Glow.copy(alpha = 0.35f), Offset(x + gaze - 1.5f, top - 1.5f), Size(19f, h + 3f), CornerRadius(9.5f))
        drawRoundRect(Glow, Offset(x + gaze, top), Size(16f, h), CornerRadius(8f, 8f * blink))
        if (blink > 0.6f) {
            drawRoundRect(Color(0xFFE8F8FF).copy(alpha = 0.9f), Offset(x + gaze + 4.5f, top + 3.5f), Size(5f, 6.5f), CornerRadius(2.5f))
        }
    }
    // Sonrisa.
    val smile = Path().apply {
        moveTo(71f, 92f)
        quadraticTo(80f, 100f, 89f, 92f)
    }
    drawPath(smile, Glow, style = Stroke(width = 3.4f, cap = StrokeCap.Round))
    // Reflejo del cristal.
    val shine = Path().apply {
        moveTo(32f, 104f)
        lineTo(32f, 48f)
        quadraticTo(32f, 44f, 36f, 44f)
        lineTo(64f, 44f)
        close()
    }
    drawPath(shine, Color.White.copy(alpha = 0.05f))
}
