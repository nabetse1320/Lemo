package app.lemo.android.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.lemo.android.phone.PhoneMode
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

/** Lo que se espera a que Android conecte el servicio de accesibilidad antes de mandar a los ajustes. */
private const val SERVICE_WAIT_MS = 4_000L

/** El interruptor «Controlar el teléfono», igual en los ajustes de Lemo flotante y en la burbuja. */
class ControlSwitch(val checked: Boolean, val set: (Boolean) -> Unit)

/**
 * Mueve «Controlar el teléfono» y el servicio de Android que necesita. Si Lemo no puede encender el
 * servicio (sin el permiso de phone/AccessibilitySwitch.kt, o porque el sistema no deja), abre los ajustes.
 */
@Composable
fun rememberControlSwitch(openSettings: () -> Unit, notice: (String) -> Unit): ControlSwitch {
    val context = LocalContext.current
    val phone by PhoneMode.state.collectAsStateWithLifecycle()
    // Android tarda un momento en conectar el servicio: mientras, el interruptor ya se ve encendido.
    var turningOn by remember { mutableStateOf(false) }
    if (turningOn) {
        LaunchedEffect(Unit) {
            val connected = withTimeoutOrNull(SERVICE_WAIT_MS) { PhoneMode.state.first { it.accessibility } } != null
            turningOn = false
            if (!connected) {
                notice("Android no encendió el servicio de Lemo. Actívalo en los ajustes de accesibilidad.")
                openSettings()
            }
        }
    }
    return ControlSwitch(phone.control || turningOn) { on ->
        val switched = PhoneMode.setControlWanted(context, on)
        turningOn = on && switched && !phone.accessibility
        if (on && !switched && !phone.accessibility) openSettings()
    }
}
