package app.lemo.android.protocol

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Herramienta phone del cerebro del portátil (src/main/phone.ts y src/host/brain/phone.ts): el host
 * pide una acción con el evento phone_request y el móvil responde con POST /v1/agent/phone/result.
 * Las coordenadas son píxeles de las capturas que manda el móvil (ver [PhoneScale]).
 */
data class PhoneRequest(
    val action: String,
    val x: Int? = null,
    val y: Int? = null,
    val x2: Int? = null,
    val y2: Int? = null,
    val durationMs: Long = 300,
    val text: String = "",
    val submit: Boolean = false,
    val key: String = "",
    val app: String = "",
    val seconds: Double = 1.0,
    /** type de un formulario seguro: "text" o "password". El texto se recoge aparte (no viene en el evento). */
    val secret: String = "",
) {
    /** Acciones que solo miran (el resto cambia algo y el host ya pidió permiso). */
    val readOnly: Boolean get() = action in READ_ONLY

    /** Necesita el servicio de accesibilidad (todo menos screenshot y wait). */
    val needsControl: Boolean get() = action != "screenshot" && action != "wait"

    companion object {
        val ACTIONS = setOf("screenshot", "ui_tree", "tap", "long_press", "swipe", "type", "key", "open_app", "wait")
        val READ_ONLY = setOf("screenshot", "ui_tree", "wait")
        val KEYS = setOf("back", "home", "recents", "notifications")

        /** null si la acción no es válida (el host ya la valida; esto es por si acaso). */
        fun parse(obj: JsonObject): PhoneRequest? {
            val action = obj.s("action") ?: return null
            if (action !in ACTIONS) return null
            val r = PhoneRequest(
                action = action,
                x = obj.i("x"),
                y = obj.i("y"),
                x2 = obj.i("x2"),
                y2 = obj.i("y2"),
                durationMs = (obj.d("duration_ms") ?: 300.0).toLong().coerceIn(50, 3000),
                text = obj.s("text").orEmpty(),
                submit = (obj["submit"] as? JsonPrimitive)?.booleanOrNull ?: false,
                key = obj.s("key").orEmpty(),
                app = obj.s("app").orEmpty(),
                seconds = (obj.d("seconds") ?: 1.0).coerceIn(0.5, 10.0),
                secret = obj.s("secret")?.takeIf { it == "text" || it == "password" }.orEmpty(),
            )
            return when (action) {
                "tap", "long_press" -> r.takeIf { it.x != null && it.y != null }
                "swipe" -> r.takeIf { it.x != null && it.y != null && it.x2 != null && it.y2 != null }
                "type" -> r.takeIf { it.text.isNotEmpty() || it.secret.isNotEmpty() }
                "key" -> r.takeIf { it.key in KEYS }
                "open_app" -> r.takeIf { it.app.isNotBlank() }
                else -> r
            }
        }
    }
}

private fun JsonObject.s(key: String): String? = (this[key] as? JsonPrimitive)?.contentOrNull
private fun JsonObject.d(key: String): Double? = (this[key] as? JsonPrimitive)?.doubleOrNull
private fun JsonObject.i(key: String): Int? = d(key)?.roundToInt()

/**
 * Escala entre la pantalla real y las capturas que ve el modelo: el lado largo de la captura mide
 * como mucho [maxSide] px. Las coordenadas del modelo se convierten a la pantalla real con [toScreen].
 */
data class PhoneScale(val screenWidth: Int, val screenHeight: Int, val maxSide: Int = DEFAULT_MAX_SIDE) {
    val factor: Float = min(1f, maxSide.toFloat() / max(1, max(screenWidth, screenHeight)))
    val shotWidth: Int = max(1, (screenWidth * factor).roundToInt())
    val shotHeight: Int = max(1, (screenHeight * factor).roundToInt())

    /** Punto de la captura → píxel real, dentro de la pantalla. */
    fun toScreen(x: Int, y: Int): Pair<Float, Float> = Pair(
        (x / factor).coerceIn(0f, (screenWidth - 1).toFloat()),
        (y / factor).coerceIn(0f, (screenHeight - 1).toFloat()),
    )

    /** Píxel real → punto de la captura. */
    fun toShot(x: Int, y: Int): Pair<Int, Int> = Pair((x * factor).roundToInt(), (y * factor).roundToInt())

    companion object {
        const val DEFAULT_MAX_SIDE = 1280
    }
}

/** Un elemento visible de la pantalla, en coordenadas reales (lo rellena el servicio de accesibilidad). */
data class UiNode(
    val role: String,
    val text: String,
    val left: Int,
    val top: Int,
    val right: Int,
    val bottom: Int,
    val clickable: Boolean = false,
    val editable: Boolean = false,
    val focused: Boolean = false,
    val checked: Boolean? = null,
)

/**
 * Texto de ui_tree para el modelo: una línea por elemento con su centro en coordenadas de captura.
 * Recorta a [maxNodes] elementos y [maxChars] caracteres.
 */
fun formatUiTree(appName: String, nodes: List<UiNode>, scale: PhoneScale, maxNodes: Int = 250, maxChars: Int = 15_000): String {
    val sb = StringBuilder()
    sb.append("App en pantalla: ").append(appName.ifBlank { "desconocida" })
        .append(". Captura de ").append(scale.shotWidth).append('×').append(scale.shotHeight).append(" px.\n")
    var shown = 0
    for (n in nodes) {
        if (shown >= maxNodes || sb.length >= maxChars) {
            sb.append("… (").append(nodes.size - shown).append(" elementos más)\n")
            break
        }
        val (cx, cy) = scale.toShot((n.left + n.right) / 2, (n.top + n.bottom) / 2)
        val (w, h) = scale.toShot(n.right - n.left, n.bottom - n.top)
        sb.append("- ").append(n.role)
        if (n.text.isNotBlank()) sb.append(" «").append(n.text.replace('\n', ' ').take(120)).append('»')
        sb.append(" en (").append(cx).append(',').append(cy).append(") ").append(w).append('×').append(h)
        val flags = buildList {
            if (n.clickable) add("tocable")
            if (n.editable) add("editable")
            if (n.focused) add("con foco")
            n.checked?.let { add(if (it) "marcado" else "sin marcar") }
        }
        if (flags.isNotEmpty()) sb.append(" [").append(flags.joinToString(", ")).append(']')
        sb.append('\n')
        shown++
    }
    if (nodes.isEmpty()) sb.append("No hay elementos legibles (puede ser un juego, un vídeo o una pantalla protegida).\n")
    return sb.toString().trimEnd()
}
