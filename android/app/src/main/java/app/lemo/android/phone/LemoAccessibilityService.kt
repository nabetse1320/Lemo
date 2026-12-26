package app.lemo.android.phone

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction
import android.view.accessibility.AccessibilityWindowInfo
import app.lemo.android.protocol.UiNode
import java.text.Normalizer
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

/**
 * Manos de Lemo en el teléfono: toques, deslizamientos, texto, botones del sistema y lectura de los
 * elementos de la pantalla. Solo actúa cuando el cerebro lo pide, con «Controlar el teléfono»
 * encendido en la app y el permiso que pidió el host. No guarda ni envía nada por su cuenta: los
 * eventos de accesibilidad solo sirven para saber qué app está delante.
 *
 * Con el control apagado, el servicio se apaga también en Android si Lemo tiene permiso para volver a
 * encenderlo ([AccessibilitySwitch]). Si no lo tiene, se queda activo: apagarlo obligaría a pasar otra
 * vez por los ajustes. Por eso, y porque encendido casi nunca se está usando, no debe notarse:
 *  - No pide canPerformGestures. Con esa capacidad, Android pasa TODOS los toques del usuario por un
 *    filtro (MotionEventInjector) mientras el servicio está activo, use Lemo el teléfono o no. Por eso
 *    toca los elementos con sus acciones (ACTION_CLICK, ACTION_SCROLL_…) y no con gestos.
 *  - Está dormido ([sleep]) hasta que hay algo que hacer ([wake]).
 */
class LemoAccessibilityService : AccessibilityService() {
    @Volatile
    private var foregroundPackage: String = ""

    @Volatile
    private var awake = false

    override fun onServiceConnected() {
        super.onServiceConnected()
        sleep()
        instance = this
        PhoneMode.setAccessibility(true)
        PhoneMode.turnOffIfUnwanted(this)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event?.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            val pkg = event.packageName?.toString().orEmpty()
            if (pkg.isNotEmpty() && pkg != packageName) foregroundPackage = pkg
        }
    }

    override fun onInterrupt() = Unit

    override fun onUnbind(intent: Intent?): Boolean {
        disconnect()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        disconnect()
        super.onDestroy()
    }

    private fun disconnect() {
        if (instance === this) instance = null
        PhoneMode.setAccessibility(false)
    }

    /**
     * Despierta a Lemo para usar el teléfono: a partir de aquí ve las ventanas y sus cambios. Espera a
     * que Android le entregue la pantalla. Se vuelve a dormir con [sleep].
     */
    suspend fun wake() {
        if (!awake) {
            awake = true
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) setCacheEnabled(true)
            configure(AWAKE_EVENTS, AWAKE_FLAGS)
        }
        forgetScreen()
        repeat(WAKE_TRIES) {
            if (rootInActiveWindow != null) return
            delay(WAKE_STEP_MS)
        }
    }

    /**
     * Deja el servicio conectado pero sin hacer nada: sin avisos de las apps (ver [IDLE_EVENTS]), sin
     * seguir las ventanas y sin copia de lo que hay en pantalla. Así el permiso no se pierde (Android
     * lo pediría otra vez) y el teléfono va como si Lemo no estuviera.
     */
    fun sleep() {
        awake = false
        configure(IDLE_EVENTS, 0)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) setCacheEnabled(false)
    }

    /** Android guarda copia de los elementos ya vistos y las páginas web no siempre avisan de sus cambios. */
    private fun forgetScreen() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) clearCache()
    }

    private fun configure(events: Int, newFlags: Int) {
        serviceInfo = (serviceInfo ?: return).apply {
            eventTypes = events
            flags = newFlags
        }
    }

    /** Toca (o mantiene pulsado, con [long]) el elemento que hay en ese punto, en píxeles reales. */
    suspend fun press(x: Int, y: Int, long: Boolean): Pair<Boolean, String> {
        val action = if (long) AccessibilityAction.ACTION_LONG_CLICK else AccessibilityAction.ACTION_CLICK
        val target = find(x, y) { node ->
            (if (long) node.isLongClickable else node.isClickable) || node.offers(action) || (!long && node.isSlider())
        } ?: return false to if (long) NO_LONG_PRESS else NO_TOUCH
        val name = named(target)
        if (!target.isEnabled) return false to "$name está desactivado: ahora no se puede tocar."
        if (!long && !target.isClickable && target.isSlider()) return slide(target, x)
        if (!target.performAction(action.id)) return false to "$name no aceptó el toque."
        return true to if (long) "Mantuve pulsado: $name." else "Toqué: $name."
    }

    /** Desliza desde un punto: mueve la lista o la página de debajo, o la barra (volumen, brillo…). */
    suspend fun swipe(x: Float, y: Float, x2: Float, y2: Float): Pair<Boolean, String> {
        val way = scrollWay(x, y, x2, y2) ?: return press(x.toInt(), y.toInt(), long = false)
        if (way.horizontal) {
            find(x.toInt(), y.toInt(), tries = 1) { it.isSlider() }?.let { return slide(it, x2.toInt()) }
        }
        var action: AccessibilityAction? = null
        suspend fun look(tries: Int, asked: ScrollWay) =
            find(x.toInt(), y.toInt(), tries) { node -> node.scrollAction(asked)?.also { action = it } != null }
        // Chrome no siempre anuncia que se puede volver atrás: si se mueve en el sentido contrario, se
        // intenta igual y responde la propia página.
        val target = look(1, way)
            ?: look(1, way.opposite)?.also { action = action?.reversed() }
            ?: look(2, way)
            ?: return false to "Ahí no hay nada que se pueda mover ${way.label}: puede que ya esté al final. $OTHER_WAY"
        val args = Bundle()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM && target.isGranularScrollingSupported) {
            val box = Rect().also(target::getBoundsInScreen)
            val size = if (way.horizontal) box.width() else box.height()
            val moved = if (way.horizontal) abs(x2 - x) else abs(y2 - y)
            if (size > 0) args.putFloat(AccessibilityNodeInfo.ACTION_ARGUMENT_SCROLL_AMOUNT_FLOAT, (moved / size).coerceIn(0.1f, 1f))
        }
        if (!target.performAction(action!!.id, args)) return false to "No se movió: puede que ya esté al final."
        return true to "Moví la pantalla ${way.label}."
    }

    private fun slide(bar: AccessibilityNodeInfo, x: Int): Pair<Boolean, String> {
        val range = bar.rangeInfo ?: return false to NO_TOUCH
        val box = Rect().also(bar::getBoundsInScreen)
        val rtl = resources.configuration.layoutDirection == View.LAYOUT_DIRECTION_RTL
        val value = sliderValue(x.toFloat(), box.left, box.right, range.min, range.max, rtl)
        val args = Bundle().apply { putFloat(AccessibilityNodeInfo.ACTION_ARGUMENT_PROGRESS_VALUE, value) }
        if (!bar.performAction(AccessibilityAction.ACTION_SET_PROGRESS.id, args)) return false to "${named(bar)} no aceptó el cambio."
        return true to "Moví la barra: ${named(bar)}."
    }

    /**
     * El elemento que hay en ese punto y sirve para lo que se quiere hacer. Una página web tarda un poco
     * en describir su contenido la primera vez, así que se vuelve a mirar antes de rendirse.
     */
    private suspend fun find(x: Int, y: Int, tries: Int = 3, accept: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? {
        repeat(tries) { attempt ->
            if (attempt > 0) {
                delay(FIND_RETRY_MS)
                forgetScreen()
            }
            val found = withContext(Dispatchers.Default) { rootAt(x, y)?.let { root -> pickAt(Element(root), x, y) { accept(it.info) } } }
            if (found != null) return found.info
        }
        return null
    }

    /** Contenido de la ventana que está delante en ese punto (un menú o un diálogo van en la suya). La de Lemo no cuenta. */
    private fun rootAt(x: Int, y: Int): AccessibilityNodeInfo? {
        val box = Rect()
        for (window in windows.sortedByDescending { it.layer }) {
            window.getBoundsInScreen(box)
            if (!box.contains(x, y)) continue
            val root = window.root ?: continue
            if (window.type != AccessibilityWindowInfo.TYPE_APPLICATION && root.packageName == packageName) continue
            return root
        }
        return rootInActiveWindow
    }

    /** Un nodo de accesibilidad visto por [pickAt]. */
    private class Element(val info: AccessibilityNodeInfo) : ScreenNode<Element> {
        private val box = Rect().also(info::getBoundsInScreen)
        override val visible: Boolean get() = info.isVisibleToUser
        override fun contains(x: Int, y: Int): Boolean = box.contains(x, y)

        // Android los da en orden de lectura; drawingOrder dice cuál queda encima.
        override fun kids(): List<Element> =
            (0 until info.childCount).mapNotNull { info.getChild(it) }.sortedBy { it.drawingOrder }.map(::Element)
    }

    private fun AccessibilityNodeInfo.offers(action: AccessibilityAction): Boolean = actionList.any { it.id == action.id }

    private fun AccessibilityNodeInfo.isSlider(): Boolean = rangeInfo != null && offers(AccessibilityAction.ACTION_SET_PROGRESS)

    private fun sliderPercent(bar: AccessibilityNodeInfo): Int {
        val range = bar.rangeInfo ?: return 0
        val size = range.max - range.min
        return if (size > 0) ((range.current - range.min) / size * 100).roundToInt() else 0
    }

    /** Acción para mover este elemento hacia [way], o null si no se mueve hacia ahí. */
    private fun AccessibilityNodeInfo.scrollAction(way: ScrollWay): AccessibilityAction? {
        val exact = when (way) {
            ScrollWay.Down -> AccessibilityAction.ACTION_SCROLL_DOWN
            ScrollWay.Up -> AccessibilityAction.ACTION_SCROLL_UP
            ScrollWay.Right -> AccessibilityAction.ACTION_SCROLL_RIGHT
            ScrollWay.Left -> AccessibilityAction.ACTION_SCROLL_LEFT
        }
        if (offers(exact)) return exact
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val page = when (way) {
                ScrollWay.Down -> AccessibilityAction.ACTION_PAGE_DOWN
                ScrollWay.Up -> AccessibilityAction.ACTION_PAGE_UP
                ScrollWay.Right -> AccessibilityAction.ACTION_PAGE_RIGHT
                ScrollWay.Left -> AccessibilityAction.ACTION_PAGE_LEFT
            }
            if (offers(page)) return page
        }
        // Muchas listas solo dicen «adelante» y «atrás»: vale si se mueven en ese sentido.
        val plain = if (way.forward) AccessibilityAction.ACTION_SCROLL_FORWARD else AccessibilityAction.ACTION_SCROLL_BACKWARD
        return plain.takeIf { offers(it) && isHorizontal() == way.horizontal }
    }

    private fun AccessibilityAction.reversed(): AccessibilityAction = OPPOSITE[this] ?: this

    private fun AccessibilityNodeInfo.isHorizontal(): Boolean {
        val cls = className?.toString().orEmpty()
        if (cls.contains("Horizontal") || cls.endsWith("ViewPager") || cls.endsWith("Gallery")) return true
        collectionInfo?.let { if ((it.rowCount == 1) != (it.columnCount == 1)) return it.rowCount == 1 }
        // Sin más datos: si los dos primeros elementos van uno al lado del otro, es horizontal.
        val a = getChild(0) ?: return false
        val b = getChild(1) ?: return false
        val boxA = Rect().also(a::getBoundsInScreen)
        val boxB = Rect().also(b::getBoundsInScreen)
        return boxB.left >= boxA.right && boxB.top < boxA.bottom
    }

    /** «Enviar», o qué es si no tiene nombre. Así el modelo sabe si acertó. Una contraseña no se dice nunca. */
    private fun named(node: AccessibilityNodeInfo): String {
        val text = if (node.isPassword) "campo de contraseña" else textIn(node, 0).orEmpty()
        return if (text.isEmpty()) roleOf(node).lowercase() + " sin nombre" else "«${text.replace('\n', ' ').take(60)}»"
    }

    private fun textIn(node: AccessibilityNodeInfo, depth: Int): String? {
        if (node.isPassword) return null
        (node.text ?: node.contentDescription)?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
        if (depth >= 4) return null
        for (i in 0 until node.childCount) node.getChild(i)?.let { textIn(it, depth + 1) }?.let { return it }
        return null
    }

    fun pressKey(key: String): Boolean {
        val action = when (key) {
            "back" -> GLOBAL_ACTION_BACK
            "home" -> GLOBAL_ACTION_HOME
            "recents" -> GLOBAL_ACTION_RECENTS
            "notifications" -> GLOBAL_ACTION_NOTIFICATIONS
            else -> return false
        }
        return performGlobalAction(action)
    }

    /**
     * Escribe en el campo con el foco (se añade a lo que ya tenga). password: es una contraseña de un
     * formulario seguro, así que solo va en un campo de contraseña y sustituye su contenido.
     */
    fun typeText(text: String, submit: Boolean, password: Boolean = false): Pair<Boolean, String> {
        val root = rootInActiveWindow ?: return false to "No veo la ventana activa del teléfono."
        val field = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf { it.isEditable }
            ?: focusedField(root)
            ?: return false to "No hay ningún campo de texto con el foco. Toca primero el campo donde hay que escribir."
        if (password && !field.isPassword) {
            return false to "El campo con el foco no es de contraseña: Lemo solo escribe contraseñas en campos de contraseña."
        }
        val current = when {
            password || field.isPassword -> ""
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && field.isShowingHintText -> ""
            else -> field.text?.toString().orEmpty()
        }
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, current + text)
        }
        if (!field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
            return false to "El campo no aceptó el texto."
        }
        if (!submit) return true to "Texto escrito."
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
            field.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
        ) {
            return true to "Texto escrito y enviado (Intro)."
        }
        return true to "Texto escrito. No pude pulsar Intro: toca el botón de enviar."
    }

    /** El campo con el foco buscándolo a mano: las páginas web no contestan a findFocus. */
    private fun focusedField(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        var left = 3000
        fun walk(node: AccessibilityNodeInfo?, depth: Int): AccessibilityNodeInfo? {
            if (node == null || depth > 80 || left-- <= 0) return null
            if (node.isFocused && node.isEditable) return node
            for (i in 0 until node.childCount) walk(node.getChild(i), depth + 1)?.let { return it }
            return null
        }
        return walk(root, 0)
    }

    /** Nombre de la app delante y sus elementos visibles con texto o que se pueden tocar. */
    fun uiNodes(): Pair<String, List<UiNode>> {
        val root = rootInActiveWindow ?: return appLabel(foregroundPackage) to emptyList()
        val pkg = root.packageName?.toString().orEmpty().ifEmpty { foregroundPackage }
        val out = mutableListOf<UiNode>()
        val rect = Rect()
        fun walk(node: AccessibilityNodeInfo?, depth: Int) {
            if (node == null || depth > 40 || out.size >= 400) return
            if (!node.isVisibleToUser) return
            node.getBoundsInScreen(rect)
            val text = listOfNotNull(
                node.text?.toString()?.takeIf { it.isNotBlank() && !(Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && node.isShowingHintText) },
                node.contentDescription?.toString()?.takeIf { it.isNotBlank() },
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) node.hintText?.toString()?.takeIf { it.isNotBlank() }?.let { "pista: $it" } else null,
            ).distinct().joinToString(" · ")
            // Las contraseñas no se leen nunca.
            val slider = node.isSlider()
            val safeText = when {
                node.isPassword -> "(campo de contraseña)"
                slider -> listOf(text, "al ${sliderPercent(node)} %").filter { it.isNotBlank() }.joinToString(" · ")
                else -> text
            }
            val interesting = node.isClickable || node.isEditable || node.isCheckable || slider || safeText.isNotBlank()
            if (interesting && rect.width() > 0 && rect.height() > 0) {
                out += UiNode(
                    role = if (slider) "Barra" else roleOf(node),
                    text = safeText,
                    left = rect.left,
                    top = rect.top,
                    right = rect.right,
                    bottom = rect.bottom,
                    clickable = node.isClickable || node.isLongClickable,
                    editable = node.isEditable,
                    focused = node.isFocused,
                    checked = if (node.isCheckable) node.isChecked else null,
                )
            }
            for (i in 0 until node.childCount) walk(node.getChild(i), depth + 1)
        }
        walk(root, 0)
        return appLabel(pkg) to out
    }

    private fun roleOf(node: AccessibilityNodeInfo): String {
        val cls = node.className?.toString().orEmpty().substringAfterLast('.')
        return when {
            node.isEditable -> "Campo"
            cls.contains("Button") -> "Botón"
            cls.contains("Switch") -> "Interruptor"
            cls.contains("CheckBox") -> "Casilla"
            cls.contains("Image") -> "Imagen"
            cls.contains("Text") -> "Texto"
            node.isClickable -> "Tocable"
            else -> cls.ifEmpty { "Elemento" }
        }
    }

    private fun appLabel(pkg: String): String = try {
        if (pkg.isEmpty()) "" else packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString()
    } catch (e: PackageManager.NameNotFoundException) {
        pkg
    }

    /** Abre una app por paquete o por su nombre visible (sin tildes ni mayúsculas). Llamar fuera del hilo principal. */
    fun openApp(query: String): Pair<Boolean, String> {
        val pm = packageManager
        val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val apps = pm.queryIntentActivities(launcher, 0)
        val wanted = fold(query)
        // Cada nombre se carga una sola vez (cargar etiquetas es lento: no se llama en el hilo principal).
        val byPackage = apps.firstOrNull { it.activityInfo.packageName.equals(query, ignoreCase = true) }
        val labeled by lazy { apps.map { it to fold(it.loadLabel(pm).toString()) } }
        val match = byPackage
            ?: labeled.firstOrNull { it.second == wanted }?.first
            ?: labeled.firstOrNull { it.second.startsWith(wanted) }?.first
            ?: labeled.firstOrNull { it.second.contains(wanted) }?.first
            ?: return false to "No encontré ninguna app llamada «$query» en el teléfono."
        val intent = pm.getLaunchIntentForPackage(match.activityInfo.packageName)
            ?: return false to "No puedo abrir «${match.loadLabel(pm)}»."
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val name = match.loadLabel(pm).toString()
        return try {
            startActivity(intent)
            true to "Abrí «$name»."
        } catch (e: RuntimeException) {
            false to "Android no dejó abrir «$name»."
        }
    }

    private fun fold(s: String): String =
        Normalizer.normalize(s.trim().lowercase(), Normalizer.Form.NFD).replace(Regex("\\p{M}+"), "")

    companion object {
        @Volatile
        var instance: LemoAccessibilityService? = null
            private set

        /**
         * Casi ninguna app lo manda, así que dormido no cuesta nada. Hace falta tenerlo pedido siempre:
         * Chrome y las páginas web dentro de otras apps miran qué pide el servicio al abrirse, no
         * después, y sin este aviso (o el de desplazarse o seleccionar) aceptan los toques sin hacerlos.
         */
        private const val IDLE_EVENTS = AccessibilityEvent.TYPE_ANNOUNCEMENT
        private const val AWAKE_EVENTS = IDLE_EVENTS or AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
        private const val AWAKE_FLAGS =
            AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
        private val OPPOSITE: Map<AccessibilityAction, AccessibilityAction> = buildList {
            add(AccessibilityAction.ACTION_SCROLL_DOWN to AccessibilityAction.ACTION_SCROLL_UP)
            add(AccessibilityAction.ACTION_SCROLL_RIGHT to AccessibilityAction.ACTION_SCROLL_LEFT)
            add(AccessibilityAction.ACTION_SCROLL_FORWARD to AccessibilityAction.ACTION_SCROLL_BACKWARD)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                add(AccessibilityAction.ACTION_PAGE_DOWN to AccessibilityAction.ACTION_PAGE_UP)
                add(AccessibilityAction.ACTION_PAGE_RIGHT to AccessibilityAction.ACTION_PAGE_LEFT)
            }
        }.flatMap { (a, b) -> listOf(a to b, b to a) }.toMap()
        private const val WAKE_TRIES = 20
        private const val WAKE_STEP_MS = 100L
        private const val FIND_RETRY_MS = 500L
        private const val OTHER_WAY =
            "En juegos, mapas o dibujos, donde no hay elementos, hace falta el «Control por ADB» del portátil."
        private const val NO_TOUCH = "En ese punto no hay ningún elemento que se pueda tocar. Mira ui_tree y usa el centro de uno «tocable». $OTHER_WAY"
        private const val NO_LONG_PRESS = "En ese punto no hay ningún elemento que acepte una pulsación larga. $OTHER_WAY"
    }
}
