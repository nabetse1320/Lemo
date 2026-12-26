package app.lemo.android.ui

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.keyframes
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Matrix
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.lemo.android.protocol.Bot
import app.lemo.android.protocol.BotEntry
import app.lemo.android.protocol.botIn
import app.lemo.android.protocol.FaceInk
import app.lemo.android.protocol.FaceShape
import app.lemo.android.protocol.LEMO_COLOR
import app.lemo.android.protocol.LEMO_FACE
import app.lemo.android.protocol.faceDef
import app.lemo.android.protocol.faceFor
import app.lemo.android.protocol.facePalette

/** La cara y el color con que se ve el personaje. */
@Immutable
data class Look(val face: String = LEMO_FACE, val color: String = LEMO_COLOR)

val LEMO_LOOK = Look()

val Bot.look: Look get() = Look(faceFor(this), color)

/** Con quién se habla en esa conversación: el bot, también en lo que lleva aparte, o Lemo. */
internal fun lookIn(sessionId: String?, bots: List<BotEntry>?): Look {
    val id = botIn(sessionId) ?: return LEMO_LOOK
    return bots?.find { it.bot.id == id }?.bot?.look ?: LEMO_LOOK
}

/** Con quién se habla en esta parte de la pantalla (lo pone LookTheme). */
val LocalLook = staticCompositionLocalOf { LEMO_LOOK }

private val Shine = Color(0xFFE8F8FF)

/** Mitad de la carcasa: desde ahí, las orejas y las esquinas quedan a la misma distancia. */
private const val CASE_MIDDLE = 75f

/** Ancho del dibujo dentro del lienzo de 160: de x 4 a 156. */
private const val DRAWN = 152f

/**
 * La cabeza de Lemo o de un bot, el mismo personaje del escritorio (src/renderer/character.ts), con la
 * cara y los colores de [look]. Parpadea de vez en cuando; con [busy] la antena brilla y los ojos miran
 * de lado a lado, y con [talking] mueve la boca. Con [onOrb] va dentro de la burbuja flotante: se centra
 * la cara, no el dibujo con su antena.
 */
@Composable
fun LemoAvatar(
    size: Dp,
    modifier: Modifier = Modifier,
    look: Look = LocalLook.current,
    busy: Boolean = false,
    talking: Boolean = false,
    description: String? = null,
    onOrb: Boolean = false,
) {
    val transition = rememberInfiniteTransition(label = "lemo")
    // Cada uno parpadea a su ritmo: varios juntos no lo hacen a la vez.
    val period = remember(look) { 3600 + (look.hashCode() and 0x7fffffff) % 2400 }
    val blink by transition.animateFloat(
        initialValue = 1f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            keyframes {
                durationMillis = period
                1f at period - 400
                0.1f at period - 300
                1f at period - 200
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
    val swing by transition.animateFloat(
        initialValue = -1f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(1400, easing = LinearEasing), RepeatMode.Reverse),
        label = "look",
    )
    val mouth by transition.animateFloat(
        initialValue = 0.2f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(170, easing = FastOutSlowInEasing), RepeatMode.Reverse),
        label = "mouth",
    )

    Spacer(
        modifier
            .size(size)
            .then(if (description != null) Modifier.semantics { contentDescription = description } else Modifier)
            .drawWithCache {
                val s = this.size.minDimension / DRAWN
                val head = Head(look, s, onOrb)
                val left = (this.size.width - DRAWN * s) / 2f - 4f * s
                val top = this.size.height / 2f - (if (onOrb) CASE_MIDDLE else 61f) * s
                onDrawBehind {
                    translate(left, top) {
                        head.draw(this, blink, glow, if (busy && !talking) swing * 3.5f * s else 0f, if (head.sways) swing * 4f else 0f, if (talking) mouth else null)
                    }
                }
            },
    )
}

/** Varias caras algo montadas, para un grupo. */
@Composable
fun Faces(looks: List<Look>, size: Dp, modifier: Modifier = Modifier) {
    Row(modifier, horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(-size * 0.22f), verticalAlignment = Alignment.CenterVertically) {
        looks.forEach { LemoAvatar(size, look = it) }
    }
}

/** El dibujo ya a su tamaño: los trazos se escalan antes de pintarlos, que si no salen con dientes de sierra. */
private class Head(look: Look, private val s: Float, private val onOrb: Boolean) {
    private class Piece(val path: Path, val fill: Brush?, val stroke: Brush?, val style: Stroke?, val opacity: Float, val pulses: Boolean = false)

    private val face = faceDef(look.face)
    private val colors = facePalette(look.color)
    private val glowColor = botColor(colors.glow)
    private val case = Brush.verticalGradient(listOf(botColor(colors.shellTop), botColor(colors.shellBottom)), startY = 28f * s, endY = 122f * s)
    private val screen = Brush.verticalGradient(listOf(botColor(colors.screenTop), botColor(colors.screenBottom)), startY = 40f * s, endY = 110f * s)
    private val ear = botColor(colors.ear)
    private val edge = botColor(colors.edge)

    val sways = face.sways

    private val top = face.top.map { piece(it, pulses = it.fill == FaceInk.Glow) }
    private val front = face.front.map { piece(it) }
    private val extra = face.extra.map { piece(it) }
    private val left = face.left.map { piece(it) }
    private val right = face.right.map { piece(it) }
    private val smile = piece(FaceShape(face.mouth, stroke = FaceInk.Glow, width = 3.4f))
    private val smileExtra = face.mouthExtra.map { piece(it) }
    private val reflection = piece(FaceShape("M32 104 L32 48 Q32 44 36 44 L64 44 Z", fill = FaceInk.White, opacity = 0.05f))

    private fun ink(ink: FaceInk): Brush = when (ink) {
        FaceInk.Shell -> case
        FaceInk.Edge -> SolidColor(edge)
        // Sobre la esfera de color, la antena se aclara.
        FaceInk.Stem -> SolidColor(botColor(if (onOrb) colors.soft else colors.stem))
        FaceInk.Deep -> SolidColor(botColor(colors.deep))
        FaceInk.Tint -> SolidColor(botColor(colors.tint))
        FaceInk.Glow -> SolidColor(glowColor)
        FaceInk.Soft -> SolidColor(botColor(colors.soft))
        FaceInk.Shine -> SolidColor(Shine)
        FaceInk.White -> SolidColor(Color.White)
        FaceInk.Ink -> SolidColor(botColor(colors.screenBottom))
    }

    private fun piece(shape: FaceShape, pulses: Boolean = false): Piece {
        val path = PathParser().parsePathString(shape.d).toPath()
        path.transform(Matrix().apply { scale(s, s) })
        return Piece(
            path,
            shape.fill?.let(::ink),
            shape.stroke?.let(::ink),
            shape.stroke?.let { Stroke(shape.width * s, cap = StrokeCap.Round, join = StrokeJoin.Round) },
            shape.opacity,
            pulses,
        )
    }

    private fun DrawScope.paint(pieces: List<Piece>, glow: Float = 1f) {
        for (p in pieces) {
            val alpha = if (p.pulses) glow else p.opacity
            p.fill?.let { drawPath(p.path, it, alpha) }
            if (p.stroke != null && p.style != null) drawPath(p.path, p.stroke, alpha, p.style)
        }
    }

    private fun DrawScope.box(color: Color, x: Float, y: Float, w: Float, h: Float, r: Float) =
        drawRoundRect(color, Offset(x * s, y * s), Size(w * s, h * s), CornerRadius(r * s))

    fun draw(scope: DrawScope, blink: Float, glow: Float, gaze: Float, sway: Float, mouth: Float?) = with(scope) {
        rotate(sway, Offset(80f * s, 30f * s)) { paint(top, glow) }
        box(ear, 10f, 60f, 10f, 26f, 4f)
        box(ear, 140f, 60f, 10f, 26f, 4f)
        drawRoundRect(case, Offset(16f * s, 28f * s), Size(128f * s, 94f * s), CornerRadius(20f * s))
        drawRoundRect(edge, Offset(16f * s, 28f * s), Size(128f * s, 94f * s), CornerRadius(20f * s), style = Stroke(1.2f * s))
        box(Color.White.copy(alpha = 0.75f), 26f, 31.5f, 64f, 4f, 2f)
        drawRoundRect(screen, Offset(28f * s, 40f * s), Size(104f * s, 70f * s), CornerRadius(11f * s))
        if (face.blush) {
            box(glowColor.copy(alpha = 0.35f), 35f, 89f, 13f, 4f, 2f)
            box(glowColor.copy(alpha = 0.35f), 112f, 89f, 13f, 4f, 2f)
        }
        paint(extra)
        // Al parpadear, los ojos se aplastan hacia su centro.
        translate(left = gaze) { scale(1f, blink, Offset(80f * s, 70f * s)) { paint(left); paint(right) } }
        if (mouth == null) {
            paint(listOf(smile))
            paint(smileExtra)
        } else {
            val h = 10f * mouth
            box(glowColor, 73f, 94f - h / 2f, 14f, h, 5f)
        }
        paint(listOf(reflection))
        paint(front)
    }
}
