package app.lemo.android.phone

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/**
 * Estado del modo flotante y de lo que el usuario ha encendido para que Lemo use el teléfono.
 * Nada se enciende solo:
 *  - overlay: Lemo flotante (servicio overlay/FloatingService, permiso «Mostrar sobre otras apps»).
 *  - see: capturas de pantalla (MediaProjection, con el aviso del sistema cada vez que se concede).
 *  - control: el interruptor «Controlar el teléfono» de Lemo está encendido Y el servicio de
 *    accesibilidad está activo en Android. Con el permiso de [AccessibilitySwitch], el interruptor lo
 *    activa y lo desactiva; sin él, se activa una vez en los ajustes y ahí se queda.
 */
object PhoneMode {
    data class State(
        val overlay: Boolean = false,
        val see: Boolean = false,
        /** El interruptor «Controlar el teléfono» de la app. */
        val controlWanted: Boolean = false,
        /** El servicio de accesibilidad está activo en Android y conectado. No basta: manda el interruptor. */
        val accessibility: Boolean = false,
        /** Conversación en la que Lemo está usando el teléfono ahora mismo (null = ninguna). */
        val workingSession: String? = null,
        /** Última acción en curso, para la burbuja («Tocando la pantalla…»). */
        val workingLabel: String = "",
    ) {
        /** Lemo puede tocar y escribir. */
        val control: Boolean get() = controlWanted && accessibility
    }

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()

    /** Ventana flotante: la oculta un momento al hacer capturas o gestos (la registra FloatingService). */
    @Volatile
    var overlay: OverlayHandle? = null

    /** Captura de pantalla activa (la crea FloatingService al conceder el permiso). */
    @Volatile
    var capture: ScreenCapture? = null

    private const val PREFS = "lemo_prefs"
    private const val KEY_CONTROL = "phone_control"

    fun load(context: Context) {
        val on = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_CONTROL, false)
        _state.update { it.copy(controlWanted = on, accessibility = LemoAccessibilityService.instance != null) }
    }

    /**
     * Mueve el interruptor «Controlar el teléfono» y, con él, el servicio de Android. false si el servicio
     * no se pudo mover desde aquí (sin el permiso de [AccessibilitySwitch]).
     */
    fun setControlWanted(context: Context, on: Boolean): Boolean {
        // Primero el interruptor: al conectarse, el servicio lo mira para saber si tiene que estar encendido.
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_CONTROL, on).apply()
        _state.update { it.copy(controlWanted = on) }
        return AccessibilitySwitch.set(context, on)
    }

    /**
     * Con el interruptor apagado, el servicio no debe quedar activo en Android (al actualizar desde una
     * versión que lo dejaba, o si se dio el permiso después). Al revés no: si el usuario lo apagó en los
     * ajustes, Lemo no lo enciende hasta que toque el interruptor.
     */
    fun turnOffIfUnwanted(context: Context) {
        if (!_state.value.controlWanted) AccessibilitySwitch.set(context, false)
    }

    fun setOverlay(on: Boolean) = _state.update { if (on) it.copy(overlay = true) else it.copy(overlay = false, see = false, workingSession = null) }
    fun setSee(on: Boolean) = _state.update { it.copy(see = on) }
    fun setAccessibility(on: Boolean) = _state.update { it.copy(accessibility = on) }
    fun setWorking(sessionId: String?, label: String = "") = _state.update { it.copy(workingSession = sessionId, workingLabel = label) }
}

/** Lo que el modo de teléfono necesita de la ventana flotante. */
interface OverlayHandle {
    /** Oculta (true) o vuelve a mostrar (false) la ventana flotante. Seguro desde cualquier hilo. */
    fun setHidden(hidden: Boolean)

    /** Pasa la ventana a burbuja para dejar el foco y la pantalla a la app que Lemo usa. */
    fun minimize()
}
