package app.lemo.android.ui.theme

import android.graphics.RenderEffect
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.asComposeRenderEffect
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import kotlin.math.ceil

// Cristal líquido de verdad (Android 13+): cada pieza de cristal vuelve a pintar lo que tiene detrás
// (la aurora y, en el chat, los mensajes) a través de un sombreador AGSL que lo dobla en el canto
// como una lente, lo difumina un poco, separa los colores en el borde y le pone brillo. Dos piezas
// cercanas pueden fundirse en una sola gota (unión suave de sus formas).
//
// «Lo que hay detrás» sale de capas grabadas: el fondo y la lista de mensajes se graban mientras se
// dibujan ([backdropSource]) y el cristal las vuelve a pintar desplazadas a su sitio. Un cristal
// nunca debe estar DENTRO de una capa que él mismo ve (se dibujaría a sí mismo): por eso la lista
// del chat solo se ofrece a la cabecera y a la caja de escribir, no a lo que va dentro de la lista.
// En Android < 13 se usa el cristal esmerilado de Glass.kt.

/** Algo que el cristal puede ver por detrás: una capa grabada y dónde está en la pantalla. */
@Stable
class BackdropSource {
    internal var layer: GraphicsLayer? = null
    internal var coords: LayoutCoordinates? = null

    internal fun origin(): Offset = coords?.takeIf { it.isAttached }?.positionInRoot() ?: Offset.Zero
}

/** Capas que ve el cristal, de atrás hacia delante. */
val LocalBackdrop = staticCompositionLocalOf<List<BackdropSource>> { emptyList() }

/** Graba lo que dibuja este elemento para que el cristal que tenga delante lo vea (y lo doble). */
fun Modifier.backdropSource(source: BackdropSource): Modifier = composed {
    val layer = rememberGraphicsLayer()
    source.layer = layer
    this
        .onGloballyPositioned { source.coords = it }
        .drawWithContent {
            layer.record { this@drawWithContent.drawContent() }
            drawLayer(layer)
        }
}

val liquidSupported: Boolean get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU

/** ¿Se dibuja aquí el cristal líquido? (Android 13+ y con algo detrás que ver.) */
@Composable
fun liquidActive(): Boolean = liquidSupported && LocalBackdrop.current.isNotEmpty()

/** Forma de cristal en coordenadas del elemento que la dibuja, con un radio por esquina. */
internal data class GlassShape(val rect: Rect, val topLeft: Float, val topRight: Float, val bottomRight: Float, val bottomLeft: Float)

/** Cómo se ve el cristal: cuánto dobla, cuánto difumina y su tinte. */
data class GlassLook(
    val depth: Float,
    val bevel: Float,
    val blur: Float,
    val tint: Color,
    val lift: Float,
    val rim: Float,
    /** Colores del canto (arriba y abajo) y su grosor en px. */
    val rimTop: Color,
    val rimBottom: Color,
    val edgeW: Float,
    /** Solo el borde de abajo (barras pegadas al borde de la pantalla). */
    val bottomOnly: Boolean = false,
)

internal fun Shape.toGlassShape(size: Size, scope: DrawScope, at: Offset = Offset.Zero): GlassShape {
    val rect = Rect(at, size)
    return when (val o = createOutline(size, scope.layoutDirection, scope)) {
        is Outline.Rounded -> GlassShape(
            rect,
            o.roundRect.topLeftCornerRadius.x,
            o.roundRect.topRightCornerRadius.x,
            o.roundRect.bottomRightCornerRadius.x,
            o.roundRect.bottomLeftCornerRadius.x,
        )
        else -> GlassShape(rect, 0f, 0f, 0f, 0f)
    }
}

private const val LENS_SHADER = """
uniform shader content;
uniform float2 origin;      // esquina del área grabada respecto al elemento (negativa: margen)
uniform float4 rectA;       // forma A: izquierda, arriba, derecha, abajo
uniform float4 radiiA;      // radios A: arriba-izq, arriba-der, abajo-der, abajo-izq
uniform float4 rectB;
uniform float4 radiiB;
uniform float count;        // 1 o 2 formas
uniform float smoothK;      // cuánto se funden las dos formas (px)
uniform float depth;        // cuánto dobla el canto (px)
uniform float bevel;        // ancho del canto curvo (px)
uniform float4 tint;        // tinte (alfa = cuánto)
uniform float lift;         // aclarado del interior
uniform float rim;          // fuerza del brillo del canto
uniform float4 rimTop;      // color del canto arriba
uniform float4 rimBottom;   // color del canto abajo
uniform float edgeW;        // grosor de la línea del canto (px)
uniform float bottomOnly;   // 1: solo se ve el borde de abajo

float sdBox(float2 p, float4 r4, float4 radii) {
    float2 c = (r4.xy + r4.zw) * 0.5;
    float2 b = (r4.zw - r4.xy) * 0.5;
    float2 q0 = p - c;
    float r = q0.x > 0.0 ? (q0.y > 0.0 ? radii.z : radii.y) : (q0.y > 0.0 ? radii.w : radii.x);
    r = min(r, min(b.x, b.y));
    float2 q = abs(q0) - b + r;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

float smin(float a, float b, float k) {
    float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
}

float sdf(float2 p) {
    float d = sdBox(p, rectA, radiiA);
    if (count > 1.5) d = smin(d, sdBox(p, rectB, radiiB), smoothK);
    return d;
}

half4 main(float2 coord) {
    float2 p = coord + origin;
    float d = sdf(p);
    float cover = clamp(0.5 - d, 0.0, 1.0);
    if (cover <= 0.0) return half4(0.0);

    // Interior profundo (casi todos los píxeles): sin lente ni canto, una sola muestra. Es lo que
    // mantiene barato el cristal grande (cabecera, caja de escribir).
    if (-d > bevel * 1.7) {
        float3 inner = mix(content.eval(coord).rgb, tint.rgb, tint.a) + lift;
        return half4(half3(inner), 1.0);
    }

    // Normal hacia fuera (gradiente del campo de distancias).
    float2 n = float2(sdf(p + float2(1.0, 0.0)) - sdf(p - float2(1.0, 0.0)),
                      sdf(p + float2(0.0, 1.0)) - sdf(p - float2(0.0, 1.0)));
    float nl = length(n);
    n = nl > 0.0001 ? n / nl : float2(0.0, -1.0);

    // Canto redondeado: dobla mucho en el borde y nada en el centro.
    float t = clamp(-d / bevel, 0.0, 1.0);
    float s = 1.0 - t;
    float bend = 1.0 - sqrt(max(1.0 - s * s, 0.0));
    float2 off = n * bend * depth;

    // El canto tira de lo que hay hacia dentro (como el borde de una lente gruesa), y un poco de
    // dispersión: rojo, verde y azul se doblan distinto. Siempre hacia dentro: fuera de la forma
    // la capa grabada no garantiza contenido.
    float3 col = float3(
        content.eval(coord - off * 0.9).r,
        content.eval(coord - off).g,
        content.eval(coord - off * 1.12).b);

    col = mix(col, tint.rgb, tint.a);
    col += lift;

    // El morado no es un borde: es el color que el cristal refleja. Un velo ancho y suave que entra
    // desde el canto, cuyo tono cambia de violeta (arriba a la izquierda) a orquídea (abajo a la
    // derecha) y que brilla más donde da la luz, con apenas una línea de brillo en el borde.
    float key = max(dot(n, normalize(float2(-0.55, -0.85))), 0.0);
    float fill = max(dot(n, normalize(float2(0.6, 0.8))), 0.0);
    // Barras pegadas arriba: sin borde por arriba ni por los lados rectos, solo por abajo y sus esquinas.
    float side = mix(1.0, smoothstep(0.05, 0.55, n.y), bottomOnly);
    float lit = (0.30 + 0.70 * max(key, fill * 0.8)) * side;
    float tone = clamp(0.5 - 0.5 * dot(n, normalize(float2(-0.6, -0.8))), 0.0, 1.0);
    float3 rimCol = mix(rimTop.rgb, rimBottom.rgb, smoothstep(0.1, 0.9, tone));
    float reach = clamp(1.0 - (-d) / (bevel * 1.7), 0.0, 1.0);
    float veil = pow(reach, 2.4) * lit * rim;
    // Más el borde de antes: una línea de color algo más firme, en el mismo degradado violeta → orquídea.
    float line = smoothstep(edgeW, 0.0, -d) * (0.55 + 0.45 * lit) * rim;
    col = mix(col, rimCol, clamp(veil * 0.42 + line * 0.9, 0.0, 0.92));
    col += pow(s, 5.0) * key * 0.12 * rim * side;   // un toque de brillo blanco

    return half4(half3(col * cover), half(cover));
}
"""

@RequiresApi(Build.VERSION_CODES.TIRAMISU)
private class LensRenderer {
    private val shader = RuntimeShader(LENS_SHADER)

    private var key: List<Any?>? = null
    private var cached: androidx.compose.ui.graphics.RenderEffect? = null

    /** El efecto solo depende de la forma y el aspecto, no de dónde está en pantalla: se reutiliza. */
    fun effect(origin: Offset, a: GlassShape, b: GlassShape?, smoothK: Float, look: GlassLook): androidx.compose.ui.graphics.RenderEffect {
        val k = listOf(origin, a, b, smoothK, look)
        cached?.let { if (k == key) return it }
        key = k
        return build(origin, a, b, smoothK, look).also { cached = it }
    }

    private fun build(origin: Offset, a: GlassShape, b: GlassShape?, smoothK: Float, look: GlassLook): androidx.compose.ui.graphics.RenderEffect {
        shader.setFloatUniform("origin", origin.x, origin.y)
        shader.setFloatUniform("rectA", a.rect.left, a.rect.top, a.rect.right, a.rect.bottom)
        shader.setFloatUniform("radiiA", a.topLeft, a.topRight, a.bottomRight, a.bottomLeft)
        val bb = b ?: a
        shader.setFloatUniform("rectB", bb.rect.left, bb.rect.top, bb.rect.right, bb.rect.bottom)
        shader.setFloatUniform("radiiB", bb.topLeft, bb.topRight, bb.bottomRight, bb.bottomLeft)
        shader.setFloatUniform("count", if (b == null) 1f else 2f)
        shader.setFloatUniform("smoothK", smoothK.coerceAtLeast(0.001f))
        shader.setFloatUniform("depth", look.depth)
        shader.setFloatUniform("bevel", look.bevel)
        shader.setFloatUniform("tint", look.tint.red, look.tint.green, look.tint.blue, look.tint.alpha)
        shader.setFloatUniform("lift", look.lift)
        shader.setFloatUniform("rim", look.rim)
        shader.setFloatUniform("rimTop", look.rimTop.red, look.rimTop.green, look.rimTop.blue, 1f)
        shader.setFloatUniform("rimBottom", look.rimBottom.red, look.rimBottom.green, look.rimBottom.blue, 1f)
        shader.setFloatUniform("edgeW", look.edgeW)
        shader.setFloatUniform("bottomOnly", if (look.bottomOnly) 1f else 0f)
        val lens = RenderEffect.createRuntimeShaderEffect(shader, "content")
        val effect = if (look.blur > 0.5f) {
            // Primero difumina, después dobla: createChainEffect(exterior, interior).
            RenderEffect.createChainEffect(lens, RenderEffect.createBlurEffect(look.blur, look.blur, Shader.TileMode.CLAMP))
        } else {
            lens
        }
        return effect.asComposeRenderEffect()
    }
}

/** La lente se calcula a media resolución y se amplía: es la mitad de ancho y de alto, un cuarto de píxeles. */
private const val LENS_SCALE = 0.5f

private fun GlassShape.scaled(k: Float) =
    GlassShape(Rect(rect.left * k, rect.top * k, rect.right * k, rect.bottom * k), topLeft * k, topRight * k, bottomRight * k, bottomLeft * k)

/** Pinta en `layer` lo que hay detrás de este elemento y lo hace pasar por la lente. */
@RequiresApi(Build.VERSION_CODES.TIRAMISU)
private fun DrawScope.drawLens(
    layer: GraphicsLayer,
    renderer: LensRenderer,
    sources: List<BackdropSource>,
    me: Offset,
    a: GlassShape,
    b: GlassShape?,
    smoothK: Float,
    look: GlassLook,
) {
    val k = LENS_SCALE
    // Área grabada: la caja de las formas más un margen para que la lente y el difuminado tengan de dónde tirar.
    val box = if (b == null) a.rect else Rect(minOf(a.rect.left, b.rect.left), minOf(a.rect.top, b.rect.top), maxOf(a.rect.right, b.rect.right), maxOf(a.rect.bottom, b.rect.bottom))
    val pad = ceil(look.depth + look.blur * 2f + 4f)
    val left = (box.left - pad).toInt()
    val top = (box.top - pad).toInt()
    val w = ((box.width + pad * 2) * k).toInt().coerceAtLeast(1)
    val h = ((box.height + pad * 2) * k).toInt().coerceAtLeast(1)
    layer.record(IntSize(w, h)) {
        scale(k, k, pivot = Offset.Zero) {
            for (s in sources) {
                val src = s.layer ?: continue
                val o = s.origin()
                translate(o.x - me.x - left, o.y - me.y - top) { drawLayer(src) }
            }
        }
    }
    layer.topLeft = IntOffset(left, top)
    layer.pivotOffset = Offset.Zero
    layer.scaleX = 1f / k
    layer.scaleY = 1f / k
    val small = look.copy(depth = look.depth * k, bevel = look.bevel * k, blur = look.blur * k, edgeW = look.edgeW * k)
    val effect = renderer.effect(Offset(left * k, top * k), a.scaled(k), b?.scaled(k), smoothK * k, small)
    if (layer.renderEffect !== effect) layer.renderEffect = effect
    drawLayer(layer)
}

/** Aspecto del cristal según el modo (claro u oscuro), si va sobre texto (`strong`) y su tinte. */
@Composable
fun liquidLook(strong: Boolean, tint: Color?): GlassLook {
    val g = LocalGlass.current
    val dark = g === DarkGlass
    val density = LocalDensity.current.density
    val base = when {
        tint != null -> tint.copy(alpha = (tint.alpha * 0.7f).coerceIn(0.1f, 0.6f))
        strong -> if (dark) Color(0xFF1B1B21).copy(alpha = 0.62f) else Color.White.copy(alpha = 0.66f)
        else -> if (dark) Color(0xFF2A2A31).copy(alpha = 0.16f) else Color.White.copy(alpha = 0.34f)
    }
    return GlassLook(
        depth = 12f * density,
        bevel = 14f * density,
        blur = (if (strong) 3f else 1.5f) * density,
        tint = base,
        lift = if (dark) 0.025f else 0.035f,
        rim = if (dark) 0.8f else 1.0f,
        rimTop = g.accentStart,
        rimBottom = g.accentEnd,
        edgeW = 2.0f * density,
    )
}

private class LensState {
    var coords: LayoutCoordinates? = null
    var position by mutableStateOf(Offset.Zero)
    fun at(): Offset = coords?.takeIf { it.isAttached }?.positionInRoot() ?: position
}

/** Cristal líquido con la forma de este elemento (dibujado detrás de su contenido). */
fun Modifier.liquidGlass(shape: Shape, look: GlassLook): Modifier = composed {
    val sources = LocalBackdrop.current
    if (!liquidSupported || sources.isEmpty()) return@composed this
    val layer = rememberGraphicsLayer()
    val renderer = remember { LensRenderer() }
    val state = remember { LensState() }
    this
        .onGloballyPositioned { state.coords = it; state.position = it.positionInRoot() }
        .drawBehind {
            state.position // vuelve a dibujar si el elemento se mueve (al desplazar una lista)
            drawLens(layer, renderer, sources, state.at(), shape.toGlassShape(size, this), null, 0f, look)
        }
}

/**
 * Dos piezas que se funden en una gota, como la caja de escribir y el botón de enviar: cada pieza
 * se marca con [part] y el contenedor común dibuja el cristal de las dos con [liquidGroup].
 */
@Stable
class LiquidGroup {
    internal var a by mutableStateOf<Pair<LayoutCoordinates, Shape>?>(null)
    internal var b by mutableStateOf<Pair<LayoutCoordinates, Shape>?>(null)
    internal var tick by mutableStateOf(0)

    fun Modifier.part(index: Int, shape: Shape): Modifier = this.onGloballyPositioned { c ->
        if (index == 0) a = c to shape else b = c to shape
        tick = 31 * c.positionInRoot().hashCode() + c.size.hashCode()
    }
}

@Composable
fun rememberLiquidGroup(): LiquidGroup = remember { LiquidGroup() }

fun Modifier.liquidGroup(group: LiquidGroup, look: GlassLook, smoothK: Float): Modifier = composed {
    val sources = LocalBackdrop.current
    if (!liquidSupported || sources.isEmpty()) return@composed this
    val layer = rememberGraphicsLayer()
    val renderer = remember { LensRenderer() }
    val state = remember { LensState() }
    this
        .onGloballyPositioned { state.coords = it; state.position = it.positionInRoot() }
        .drawBehind {
            group.tick
            state.position
            val me = state.at()
            fun local(p: Pair<LayoutCoordinates, Shape>): GlassShape? {
                val c = p.first.takeIf { it.isAttached } ?: return null
                val at = c.positionInRoot() - me
                return p.second.toGlassShape(Size(c.size.width.toFloat(), c.size.height.toFloat()), this, at)
            }
            val pa = group.a?.let(::local) ?: return@drawBehind
            drawLens(layer, renderer, sources, me, pa, group.b?.let(::local), smoothK, look)
        }
}
