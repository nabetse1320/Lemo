package app.lemo.android.phone

/**
 * Lo mínimo de un elemento de la pantalla para decidir sobre cuál actuar. Sin nada de Android, para
 * poder probarlo; lo implementa LemoAccessibilityService con los nodos de accesibilidad.
 */
interface ScreenNode<N : ScreenNode<N>> {
    val visible: Boolean
    fun contains(x: Int, y: Int): Boolean

    /** Hijos en el orden en que se dibujan: el último queda encima. */
    fun kids(): List<N>
}

/** Tope de elementos que se miran: una página enorme no puede dejar a Lemo pensando. */
private const val PICK_MAX_NODES = 3000
private const val PICK_MAX_DEPTH = 80

/**
 * El elemento que recibiría un toque en ([x], [y]), igual que lo reparte Android: primero los hijos,
 * de delante hacia atrás, y si ninguno lo [accept]a, el propio elemento. null si no hay ninguno.
 */
fun <N : ScreenNode<N>> pickAt(root: N, x: Int, y: Int, accept: (N) -> Boolean): N? {
    // Casi siempre el hijo está dentro del padre. Si así no aparece nada, se mira también en los que
    // se salen del suyo (pasa en páginas web y con vistas que no recortan).
    return search(root, x, y, prune = true, accept) ?: search(root, x, y, prune = false, accept)
}

private fun <N : ScreenNode<N>> search(root: N, x: Int, y: Int, prune: Boolean, accept: (N) -> Boolean): N? {
    var left = PICK_MAX_NODES
    fun walk(node: N, depth: Int): N? {
        if (depth > PICK_MAX_DEPTH || left-- <= 0 || !node.visible) return null
        val inside = node.contains(x, y)
        if (prune && !inside) return null
        val kids = node.kids()
        for (i in kids.indices.reversed()) walk(kids[i], depth + 1)?.let { return it }
        return node.takeIf { inside && accept(it) }
    }
    return walk(root, 0)
}

/** Hacia dónde se mueve lo que se ve al deslizar el dedo: con el dedo hacia arriba se baja por la página. */
enum class ScrollWay(val horizontal: Boolean, val forward: Boolean, val label: String) {
    Down(false, true, "hacia abajo"),
    Up(false, false, "hacia arriba"),
    Right(true, true, "hacia la derecha"),
    Left(true, false, "hacia la izquierda");

    val opposite: ScrollWay get() = entries.first { it.horizontal == horizontal && it.forward != forward }
}

/** null si el dedo casi no se mueve ([slop] px): eso es un toque, no un deslizamiento. */
fun scrollWay(x: Float, y: Float, x2: Float, y2: Float, slop: Float = 24f): ScrollWay? {
    val dx = x2 - x
    val dy = y2 - y
    val ax = kotlin.math.abs(dx)
    val ay = kotlin.math.abs(dy)
    return when {
        maxOf(ax, ay) < slop -> null
        ax > ay -> if (dx < 0) ScrollWay.Right else ScrollWay.Left
        else -> if (dy < 0) ScrollWay.Down else ScrollWay.Up
    }
}

/** Valor de una barra (volumen, brillo…) al soltar el dedo en [x], entre [min] y [max]. */
fun sliderValue(x: Float, left: Int, right: Int, min: Float, max: Float, rtl: Boolean = false): Float {
    if (right <= left) return min
    val part = ((x - left) / (right - left)).coerceIn(0f, 1f)
    return min + (max - min) * (if (rtl) 1f - part else part)
}
