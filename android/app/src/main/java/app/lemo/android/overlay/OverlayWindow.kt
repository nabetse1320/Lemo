package app.lemo.android.overlay

import android.content.Context
import android.graphics.PixelFormat
import android.graphics.Rect
import android.os.Build
import android.view.WindowInsets
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.widget.FrameLayout
import android.view.WindowManager
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewCompositionStrategy
import androidx.lifecycle.setViewTreeLifecycleOwner
import androidx.lifecycle.setViewTreeViewModelStoreOwner
import androidx.savedstate.setViewTreeSavedStateRegistryOwner
import app.lemo.android.phone.OverlayHandle
import app.lemo.android.phone.realScreen
import app.lemo.android.ui.AppViewModel
import app.lemo.android.ui.theme.LemoTheme
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Ventana de Lemo flotante sobre las demás apps (TYPE_APPLICATION_OVERLAY): una burbuja que se
 * arrastra y, al tocarla, el chat compacto. En burbuja no toma el foco. Con el chat abierto lo toma
 * (para escribir), pero en cuanto se toca fuera lo suelta: así la app de detrás recupera el teclado y
 * el botón Atrás. Al volver a tocar el chat, lo recupera. Atrás con el chat enfocado lo minimiza.
 */
class OverlayWindow(
    private val context: Context,
    private val vm: AppViewModel,
    private val actions: FloatingActions,
) : OverlayHandle {
    private val wm = context.getSystemService(WindowManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private val owner = OverlayOwner()
    private val density = context.resources.displayMetrics.density

    /** true: chat abierto; false: burbuja. */
    var expanded by mutableStateOf(false)
        private set

    private var bubbleX = 0
    private var bubbleY = (180 * density).roundToInt()
    private var panelX = (8 * density).roundToInt()
    private var panelY = (60 * density).roundToInt()
    private var added = false

    /**
     * Borde superior del teclado en coordenadas de pantalla (null = teclado cerrado). Android no
     * redimensiona las ventanas flotantes por el teclado: el chat se encoge o sube él mismo.
     */
    private var imeTop: Int? = null

    private val params = WindowManager.LayoutParams(
        WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
        BUBBLE_FLAGS,
        PixelFormat.TRANSLUCENT,
    ).apply {
        gravity = Gravity.TOP or Gravity.START
        x = bubbleX
        y = bubbleY
        softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
    }

    private val compose = ComposeView(context).apply {
        setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnDetachedFromWindow)
        setContent {
            LemoTheme {
                FloatingLemo(vm = vm, window = this@OverlayWindow, actions = actions)
            }
        }
    }

    /** Raíz de la ventana: ve los toques de fuera (FLAG_WATCH_OUTSIDE_TOUCH) y la tecla Atrás. */
    private val view = object : FrameLayout(context) {
        override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
            if (ev.actionMasked == MotionEvent.ACTION_OUTSIDE) {
                releaseFocus()
                return false
            }
            if (ev.actionMasked == MotionEvent.ACTION_DOWN) takeFocus()
            return super.dispatchTouchEvent(ev)
        }

        override fun dispatchKeyEvent(event: KeyEvent): Boolean {
            if (event.keyCode == KeyEvent.KEYCODE_BACK && expanded) {
                if (event.action == KeyEvent.ACTION_UP) collapse()
                return true
            }
            return super.dispatchKeyEvent(event)
        }
    }.apply {
        setViewTreeLifecycleOwner(owner)
        setViewTreeSavedStateRegistryOwner(owner)
        setViewTreeViewModelStoreOwner(owner)
        addView(compose, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    }

    /** Toque fuera del chat abierto: deja el foco (y el teclado) a la app de detrás. */
    private fun releaseFocus() {
        if (!expanded || params.flags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE != 0) return
        params.flags = params.flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
        imeTop = null
        main.removeCallbacks(imePoll)
        fitPanel()
    }

    /** Toque dentro del chat abierto: vuelve a tomar el foco para poder escribir. */
    private fun takeFocus() {
        if (!expanded || params.flags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE == 0) return
        params.flags = params.flags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE.inv()
        update()
    }

    /** Barra de estado: el origen de params.y en las ventanas flotantes (lo da el área visible). */
    private var topInset = 0

    /**
     * Las ventanas flotantes no reciben las medidas del teclado como insets, pero su área visible sí
     * termina donde empieza el teclado: de ahí sale imeTop.
     */
    private val imeWatcher = android.view.ViewTreeObserver.OnGlobalLayoutListener { checkIme() }

    /** Con el chat encogido, cerrar el teclado no provoca un nuevo layout: se mira cada medio segundo. */
    private val imePoll = object : Runnable {
        override fun run() {
            checkIme()
            if (imeTop != null && added) main.postDelayed(this, 500)
        }
    }

    private fun checkIme() {
        if (!expanded || !added) return
        val frame = Rect()
        view.getWindowVisibleDisplayFrame(frame)
        topInset = frame.top
        val (_, sh) = realScreen(context)
        val tall = sh - frame.bottom > (120 * density).roundToInt()
        // Android 11+ dice bien si el teclado está abierto (el área visible puede quedarse con el valor viejo).
        val open = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            tall && view.rootWindowInsets?.isVisible(WindowInsets.Type.ime()) == true
        } else {
            tall
        }
        val top = if (open) frame.bottom else null
        if (top != imeTop) {
            val wasClosed = imeTop == null
            imeTop = top
            fitPanel()
            if (wasClosed && top != null) main.postDelayed(imePoll, 500)
        }
    }

    fun show() {
        if (added) return
        owner.create()
        wm.addView(view, params)
        view.viewTreeObserver.addOnGlobalLayoutListener(imeWatcher)
        added = true
    }

    fun remove() {
        if (!added) return
        added = false
        try {
            wm.removeView(view)
        } catch (e: IllegalArgumentException) {
            // Ya no estaba.
        }
        owner.destroy()
    }

    /** Arrastre: mueve la ventana dentro de la pantalla. */
    fun moveBy(dx: Float, dy: Float) {
        val (sw, sh) = realScreen(context)
        val w = view.width.takeIf { it > 0 } ?: (64 * density).roundToInt()
        val h = view.height.takeIf { it > 0 } ?: (64 * density).roundToInt()
        params.x = (params.x + dx.roundToInt()).coerceIn(0, maxOf(0, sw - w))
        params.y = (params.y + dy.roundToInt()).coerceIn(0, maxOf(0, sh - h))
        if (expanded) {
            panelX = params.x
            panelY = params.y
        } else {
            bubbleX = params.x
            bubbleY = params.y
        }
        update()
    }

    /** Al soltar la burbuja, se pega al borde más cercano. */
    fun snapBubble() {
        if (expanded) return
        val (sw, _) = realScreen(context)
        val w = view.width.takeIf { it > 0 } ?: (64 * density).roundToInt()
        params.x = if (params.x + w / 2 < sw / 2) 0 else sw - w
        bubbleX = params.x
        update()
    }

    fun expand() {
        if (expanded) return
        val (sw, sh) = realScreen(context)
        val margin = (8 * density).roundToInt()
        val width = min(sw - 2 * margin, (400 * density).roundToInt())
        val height = panelHeight(sh)
        params.width = width
        params.height = height
        params.x = panelX.coerceIn(0, maxOf(0, sw - width))
        params.y = panelY.coerceIn(0, maxOf(0, sh - height))
        params.flags = PANEL_FLAGS
        expanded = true
        update()
    }

    private fun panelHeight(screenHeight: Int): Int = min((screenHeight * 0.62f).roundToInt(), (620 * density).roundToInt())

    /** Ajusta el chat abierto para que la caja de escribir quede siempre encima del teclado. */
    private fun fitPanel() {
        if (!expanded) return
        val (_, sh) = realScreen(context)
        val desired = panelHeight(sh)
        val top = imeTop
        if (top == null) {
            params.height = desired
            params.y = panelY.coerceIn(0, maxOf(0, sh - desired))
        } else {
            // params.y no cuenta la barra de estado; imeTop es de pantalla.
            val offset = topInset
            val margin = (6 * density).roundToInt()
            val minHeight = (300 * density).roundToInt()
            val limit = top - offset - margin
            var y = panelY
            var h = min(desired, limit - y)
            if (h < minHeight) {
                h = min(desired, minHeight)
                y = maxOf(0, limit - h)
            }
            params.y = y
            params.height = maxOf(h, (160 * density).roundToInt())
        }
        update()
    }

    fun collapse() {
        if (!expanded) return
        imeTop = null
        main.removeCallbacks(imePoll)
        params.width = WindowManager.LayoutParams.WRAP_CONTENT
        params.height = WindowManager.LayoutParams.WRAP_CONTENT
        params.x = bubbleX
        params.y = bubbleY
        params.flags = BUBBLE_FLAGS
        expanded = false
        update()
    }

    override fun minimize() = onMain { collapse() }

    override fun setHidden(hidden: Boolean) = onMain {
        view.alpha = if (hidden) 0f else 1f
        // Android 12+ bloquea los toques que atraviesan una ventana flotante opaca aunque no sea tocable:
        // cuenta la opacidad de la ventana (no la de la vista), así que se deja del todo transparente.
        params.alpha = if (hidden) 0f else 1f
        params.flags = if (hidden) {
            params.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        } else {
            params.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
        }
        update()
    }

    /** Con un formulario seguro abierto, Android no deja capturar la ventana (ni «Ver la pantalla» de Lemo). */
    private var secure = false

    /** Lo llama el chat flotante mientras muestra un formulario seguro. */
    fun setSecure(on: Boolean) = onMain {
        if (secure == on) return@onMain
        secure = on
        update()
    }

    private fun update() {
        if (!added) return
        params.flags = if (secure) {
            params.flags or WindowManager.LayoutParams.FLAG_SECURE
        } else {
            params.flags and WindowManager.LayoutParams.FLAG_SECURE.inv()
        }
        try {
            wm.updateViewLayout(view, params)
        } catch (e: IllegalArgumentException) {
            // La ventana ya se quitó.
        }
    }

    private fun onMain(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) block() else main.post(block)
    }

    private companion object {
        const val BUBBLE_FLAGS = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
            WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS
        const val PANEL_FLAGS = WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
            WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH
    }
}

/** Lo que la ventana flotante puede pedir al servicio. */
interface FloatingActions {
    /** Cierra Lemo flotante (y deja de ver y controlar el teléfono). */
    fun close()

    /** Abre la app completa en la conversación actual. */
    fun openApp()

    /** Detiene a Lemo mientras usa el teléfono. */
    fun stopWork()
}
