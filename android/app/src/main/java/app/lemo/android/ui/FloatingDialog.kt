package app.lemo.android.ui

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.lemo.android.overlay.BubbleOrb
import app.lemo.android.overlay.BubbleSize
import app.lemo.android.overlay.FloatingService
import app.lemo.android.phone.AccessibilitySwitch
import app.lemo.android.phone.PhoneMode
import app.lemo.android.phone.captureIntent
import app.lemo.android.service.BackgroundAlerts
import kotlin.math.roundToInt

/**
 * Ajustes de Lemo flotante: qué permiso usa cada cosa y para qué. Nada se enciende sin tocarlo:
 * la burbuja necesita «Mostrar sobre otras apps»; ver la pantalla, el aviso de captura del sistema;
 * controlar el teléfono, el servicio de accesibilidad de Lemo. Si Lemo tiene permiso para moverlo
 * (phone/AccessibilitySwitch.kt), el interruptor lo enciende y lo apaga en Android; si no, se activa una
 * vez en los ajustes y el interruptor solo enciende y apaga el control.
 */
@Composable
fun FloatingDialog(vm: AppViewModel, dismiss: () -> Unit) {
    val context = LocalContext.current
    val phone by PhoneMode.state.collectAsStateWithLifecycle()
    var canOverlay by remember { mutableStateOf(Settings.canDrawOverlays(context)) }
    var canSwitch by remember { mutableStateOf(AccessibilitySwitch.allowed(context)) }
    // Al volver de los ajustes del sistema se vuelve a mirar qué se concedió.
    LifecycleResumeEffect(Unit) {
        canOverlay = Settings.canDrawOverlays(context)
        canSwitch = AccessibilitySwitch.allowed(context)
        onPauseOrDispose { }
    }

    val notifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    val capture = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val data = result.data
        if (result.resultCode == Activity.RESULT_OK && data != null) {
            FloatingService.startCapture(context, result.resultCode, data)
        } else {
            vm.showMessage("Sin el permiso de captura, Lemo no puede ver tu pantalla.")
        }
    }

    fun open(intent: Intent) {
        try {
            context.startActivity(intent)
        } catch (e: ActivityNotFoundException) {
            vm.showMessage("No pude abrir los ajustes del teléfono.")
        }
    }

    val control = rememberControlSwitch({ open(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }, vm::showMessage)

    fun startFloating() {
        if (!Settings.canDrawOverlays(context)) {
            open(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${context.packageName}")))
            return
        }
        // El aviso fijo de Lemo flotante (con «Detener» y «Cerrar») necesita permiso de notificaciones en Android 13+.
        if (Build.VERSION.SDK_INT >= 33 && !BackgroundAlerts.notificationsAllowed(context)) {
            notifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
        FloatingService.start(context)
    }

    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text("Lemo flotante") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(
                    "Lemo flota sobre tus apps como en el PC: una burbuja que puedes arrastrar y, al tocarla, el mismo chat " +
                        "que en la app, conectado a tu portátil. Lo que enciendas aquí solo se usa cuando tú le pides algo a Lemo.",
                    style = MaterialTheme.typography.bodyMedium,
                )
                Spacer(Modifier.height(14.dp))

                Setting(
                    title = "Burbuja flotante",
                    body = "Permiso «Mostrar sobre otras apps». Muestra la burbuja y el chat encima de lo que estés usando. " +
                        "Mantenla pulsada para encender y apagar lo de aquí abajo sin abrir la app. Mientras está encendida " +
                        "verás un aviso fijo con «Cerrar».",
                    checked = phone.overlay,
                    onChange = { on -> if (on) startFloating() else FloatingService.stop(context) },
                    extra = if (!canOverlay) "Falta el permiso: al encenderlo se abren los ajustes del teléfono." else null,
                )
                BubbleSizeSetting()
                Setting(
                    title = "Ver la pantalla",
                    body = "Captura de pantalla de Android (MediaProjection). El sistema te pide permiso con su propio aviso y " +
                        "muestra que se está compartiendo la pantalla. Lemo solo hace capturas cuando se lo pides; se envían a la IA " +
                        "de tu portátil para que las mire y no se guardan en el teléfono.",
                    checked = phone.see,
                    enabled = phone.overlay,
                    onChange = { on ->
                        if (on) {
                            capture.launch(captureIntent(context))
                        } else {
                            FloatingService.stopCapture(context)
                        }
                    },
                    extra = if (!phone.overlay) "Enciende primero la burbuja flotante." else null,
                )
                Setting(
                    title = "Controlar el teléfono",
                    body = "Le deja abrir apps, tocar, deslizar, escribir, pulsar Atrás/Inicio/Recientes y leer los textos de la " +
                        "pantalla (nunca las contraseñas), como si lo usaras tú. Antes del primer paso que cambia algo te pide " +
                        "permiso, y lo paras con «Detener».",
                    checked = control.checked,
                    enabled = true,
                    onChange = control.set,
                    note = if (canSwitch) {
                        "Al apagarlo, el servicio de accesibilidad se apaga también en Android. Hazlo antes de abrir la app de tu " +
                            "banco: algunas no dejan entrar mientras está encendido."
                    } else if (phone.accessibility) {
                        "Android ya le dio el permiso de accesibilidad: enciéndelo y apágalo aquí cuando quieras. Aunque lo apagues, el " +
                            "servicio sigue activo en Android; si la app de tu banco avisa, apágalo en los ajustes de accesibilidad."
                    } else {
                        "Solo la primera vez se abren los ajustes de accesibilidad: activa «Lemo · Controlar el teléfono» (a veces está " +
                            "en «Apps instaladas» o «Servicios descargados»). Android solo lo vuelve a pedir si fuerzas la detención de Lemo."
                    },
                )
                Text(
                    "Las acciones las decide Lemo en tu portátil. Al cerrar Lemo flotante deja de ver y de tocar. Los permisos " +
                        "siguen concedidos; para retirarlos, usa los ajustes de Android.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = { TextButton(onClick = dismiss) { Text("Listo") } },
    )
}

/** Tamaño de la burbuja, con una muestra al lado; la que está en pantalla cambia a la vez. */
@Composable
private fun BubbleSizeSetting() {
    val context = LocalContext.current
    val size by BubbleSize.dp.collectAsStateWithLifecycle()
    Column(Modifier.fillMaxWidth().padding(bottom = 14.dp)) {
        Text("Tamaño de la burbuja", style = MaterialTheme.typography.titleSmall)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Slider(
                value = size.toFloat(),
                onValueChange = { BubbleSize.set(context, it.roundToInt()) },
                valueRange = BubbleSize.RANGE.first.toFloat()..BubbleSize.RANGE.last.toFloat(),
                modifier = Modifier.weight(1f).semantics { contentDescription = "Tamaño de la burbuja" },
            )
            Spacer(Modifier.width(12.dp))
            Box(Modifier.size((BubbleSize.RANGE.last + 8).dp), contentAlignment = Alignment.Center) { BubbleOrb(size.dp) }
        }
        Text(
            "Si no la usas durante unos segundos se vuelve semitransparente; al tocarla vuelve a verse entera.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun Setting(
    title: String,
    body: String,
    checked: Boolean,
    onChange: (Boolean) -> Unit,
    enabled: Boolean = true,
    extra: String? = null,
    note: String? = null,
) {
    Column(Modifier.fillMaxWidth().padding(bottom = 14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
            Spacer(Modifier.width(8.dp))
            Switch(checked = checked, onCheckedChange = onChange, enabled = enabled)
        }
        Text(body, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (note != null) {
            Spacer(Modifier.height(4.dp))
            Text(note, style = MaterialTheme.typography.bodySmall)
        }
        if (extra != null) {
            Spacer(Modifier.height(4.dp))
            Text(extra, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        }
    }
}
