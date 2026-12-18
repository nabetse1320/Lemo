package app.lemo.android.phone

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import app.lemo.android.protocol.UiNode
import java.text.Normalizer
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine

/**
 * Manos de Lemo en el teléfono: toques, deslizamientos, texto, botones del sistema y lectura de los
 * elementos de la pantalla. Solo actúa cuando el cerebro lo pide, con «Controlar el teléfono»
 * encendido en la app y el permiso que pidió el host. No guarda ni envía nada por su cuenta: los
 * eventos de accesibilidad solo sirven para saber qué app está delante.
 */
class LemoAccessibilityService : AccessibilityService() {
    @Volatile
    private var foregroundPackage: String = ""

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        PhoneMode.setAccessibility(true)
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

    /** Toque, pulsación larga o deslizamiento en píxeles reales. true si el sistema lo completó. */
    suspend fun gesture(x: Float, y: Float, x2: Float = x, y2: Float = y, durationMs: Long): Boolean {
        val path = Path().apply {
            moveTo(x, y)
            lineTo(x2, y2)
        }
        val stroke = GestureDescription.StrokeDescription(path, 0, durationMs.coerceIn(1, 10_000))
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        return suspendCancellableCoroutine { cont ->
            val ok = dispatchGesture(gesture, object : GestureResultCallback() {
                override fun onCompleted(gestureDescription: GestureDescription?) {
                    if (cont.isActive) cont.resume(true)
                }

                override fun onCancelled(gestureDescription: GestureDescription?) {
                    if (cont.isActive) cont.resume(false)
                }
            }, null)
            if (!ok && cont.isActive) cont.resume(false)
        }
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

    /** Escribe en el campo con el foco (añade al texto que ya tenga). Devuelve el texto para el modelo. */
    /**
     * Escribe en el campo con el foco (se añade a lo que ya tenga). password: es una contraseña de un
     * formulario seguro, así que solo va en un campo de contraseña y sustituye su contenido.
     */
    fun typeText(text: String, submit: Boolean, password: Boolean = false): Pair<Boolean, String> {
        val root = rootInActiveWindow ?: return false to "No veo la ventana activa del teléfono."
        val field = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf { it.isEditable }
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
            val safeText = if (node.isPassword) "(campo de contraseña)" else text
            val interesting = node.isClickable || node.isEditable || node.isCheckable || safeText.isNotBlank()
            if (interesting && rect.width() > 0 && rect.height() > 0) {
                out += UiNode(
                    role = roleOf(node),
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
    }
}
