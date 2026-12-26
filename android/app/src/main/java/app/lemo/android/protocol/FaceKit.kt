package app.lemo.android.protocol

// Las caras de los bots y sus colores, los mismos que en el PC (ver src/shared/faces.ts). El catálogo
// está en Faces.kt, que se genera. Puro, sin Android.

/** De qué color va un trazo de la cara. */
enum class FaceInk { Shell, Edge, Stem, Deep, Tint, Glow, Soft, Shine, White, Ink }

/** Un trazo SVG en el lienzo de 160×160 del personaje. */
data class FaceShape(
    val d: String,
    val fill: FaceInk? = null,
    val stroke: FaceInk? = null,
    val width: Float = 0f,
    val opacity: Float = 1f,
)

data class FaceDef(
    val id: String,
    val label: String,
    /** Detrás de la carcasa: antena, orejas, gorros. */
    val top: List<FaceShape> = emptyList(),
    /** Encima de la carcasa. */
    val front: List<FaceShape> = emptyList(),
    val left: List<FaceShape> = emptyList(),
    val right: List<FaceShape> = emptyList(),
    /** Dentro de la pantalla, sin parpadear. */
    val extra: List<FaceShape> = emptyList(),
    val mouth: String,
    /** Va con la boca en reposo: se quita al hablar. */
    val mouthExtra: List<FaceShape> = emptyList(),
    val blush: Boolean = false,
    /** Lo de arriba se balancea. */
    val sways: Boolean = false,
)

const val LEMO_FACE = "lemo"
const val LEMO_COLOR = "#b98cff"

fun faceDef(id: String?): FaceDef = FACES.find { it.id == id } ?: FACES.first()

/** Un bot sin cara elegida tiene siempre la misma, que sale de su id. */
fun faceFor(bot: Bot): String {
    if (FACES.any { it.id == bot.face }) return bot.face!!
    val n = bot.id.fold(0) { n, c -> (n * 31 + c.code) % 65521 }
    return FACES[1 + n % (FACES.size - 1)].id
}

/** La cara que menos se repite, para uno nuevo. La de Lemo se queda para Lemo. */
fun freeBotFace(bots: List<Bot>): String = FACES.drop(1).minBy { face -> bots.count { it.face == face.id } }.id

/** Los colores del personaje, en «#rrggbb». */
data class FacePalette(
    val shellTop: String,
    val shellBottom: String,
    val edge: String,
    val ear: String,
    val stem: String,
    val deep: String,
    val tint: String,
    val glow: String,
    val soft: String,
    val screenTop: String,
    val screenBottom: String,
)

private val LEMO_PALETTE = FacePalette(
    shellTop = "#f8f5fe", shellBottom = "#cbc2de", edge = "#aea4c6", ear = "#bbb1d2", stem = "#9488ae", deep = "#7a45f0", tint = "#b98cff",
    glow = "#b98cff", soft = "#e2c8ff", screenTop = "#1f1442", screenBottom = "#0b0620",
)

private val HEX = Regex("#[0-9a-f]{6}")

/** El color de `from` a `to` según `share` (0..1). */
fun mixHex(from: String, to: String, share: Double): String = buildString {
    append('#')
    for (i in 1..5 step 2) {
        val a = from.substring(i, i + 2).toInt(16)
        val b = to.substring(i, i + 2).toInt(16)
        append(kotlin.math.floor(a + (b - a) * share + 0.5).toInt().toString(16).padStart(2, '0'))
    }
}

fun facePalette(color: String): FacePalette {
    val c = color.lowercase().takeIf { HEX.matches(it) } ?: LEMO_COLOR
    if (c == LEMO_COLOR) return LEMO_PALETTE
    return FacePalette(
        shellTop = mixHex(c, "#ffffff", 0.82), shellBottom = mixHex(c, "#ffffff", 0.4), edge = mixHex(c, "#1b1430", 0.12), ear = mixHex(c, "#ffffff", 0.22),
        stem = mixHex(c, "#1b1430", 0.25), deep = mixHex(c, "#1b1430", 0.38), tint = c, glow = mixHex(c, "#ffffff", 0.45), soft = mixHex(c, "#ffffff", 0.76),
        screenTop = mixHex(c, "#0b0620", 0.76), screenBottom = mixHex(c, "#06030f", 0.92),
    )
}
