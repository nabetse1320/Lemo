package app.lemo.android.ui

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.lemo.android.overlay.FloatingService
import app.lemo.android.phone.LemoAccessibilityService
import app.lemo.android.phone.PhoneMode
import app.lemo.android.service.BackgroundAlerts

/**
 * Ajustes de Lemo flotante: qué permiso usa cada cosa y para qué. Nada se enciende sin tocarlo:
 * la burbuja necesita «Mostrar sobre otras apps»; ver la pantalla, el aviso de captura del sistema;
 * controlar el teléfono, el servicio de accesibilidad de Lemo.
 */
@Composable
fun FloatingDialog(vm: AppViewModel, dismiss: () -> Unit) {
    val context = LocalContext.current
    val phone by PhoneMode.state.collectAsStateWithLifecycle()
    var canOverlay by remember { mutableStateOf(Settings.canDrawOverlays(context)) }
    // Al volver de los ajustes del sistema se vuelve a mirar qué se concedió.
    LifecycleResumeEffect(Unit) {
        canOverlay = Settings.canDrawOverlays(context)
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
                        "Mientras está encendida verás un aviso fijo con «Cerrar».",
                    checked = phone.overlay,
                    onChange = { on -> if (on) startFloating() else FloatingService.stop(context) },
                    extra = if (!canOverlay) "Falta el permiso: al encenderlo se abren los ajustes del teléfono." else null,
                )
                Setting(
                    title = "Ver la pantalla",
                    body = "Captura de pantalla de Android (MediaProjection). El sistema te pide permiso con su propio aviso y " +
                        "muestra que se está compartiendo la pantalla. Lemo solo hace capturas cuando se lo pides; se envían a la IA " +
                        "de tu portátil para que las mire y no se guardan en el teléfono.",
                    checked = phone.see,
                    enabled = phone.overlay,
                    onChange = { on ->
                        if (on) {
                            val mpm = context.getSystemService(MediaProjectionManager::class.java)
                            capture.launch(mpm.createScreenCaptureIntent())
                        } else {
                            FloatingService.stopCapture(context)
                        }
                    },
                    extra = if (!phone.overlay) "Enciende primero la burbuja flotante." else null,
                )
                Setting(
                    title = "Controlar el teléfono",
                    body = "Servicio de accesibilidad de Lemo. Le deja abrir apps, tocar, deslizar, escribir, pulsar Atrás/Inicio/Recientes " +
                        "y leer los textos de la pantalla (nunca las contraseñas), como si lo usaras tú. Al encenderlo se abren los " +
                        "ajustes de accesibilidad: activa «Lemo · Controlar el teléfono» (a veces está en «Apps instaladas» o «Servicios " +
                        "descargados»). Antes del primer paso que cambia algo te pide permiso, y lo paras con «Detener».",
                    checked = phone.accessibility,
                    enabled = true,
                    onChange = { on ->
                        if (on) {
                            PhoneMode.setControlWanted(context, true)
                            open(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                        } else {
                            PhoneMode.setControlWanted(context, false)
                            LemoAccessibilityService.instance?.disableSelf()
                        }
                    },
                )
                Text(
                    "Las acciones las decide Lemo en tu portátil. Para apagarlo todo, cierra Lemo flotante; para retirar los permisos, " +
                        "usa los ajustes de Android.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = { TextButton(onClick = dismiss) { Text("Listo") } },
    )
}

@Composable
private fun Setting(
    title: String,
    body: String,
    checked: Boolean,
    onChange: (Boolean) -> Unit,
    enabled: Boolean = true,
    extra: String? = null,
    action: Pair<String, () -> Unit>? = null,
) {
    Column(Modifier.fillMaxWidth().padding(bottom = 14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
            Spacer(Modifier.width(8.dp))
            Switch(checked = checked, onCheckedChange = onChange, enabled = enabled)
        }
        Text(body, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (extra != null) {
            Spacer(Modifier.height(4.dp))
            Text(extra, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        }
        if (action != null) {
            TextButton(onClick = action.second) { Text(action.first) }
        }
    }
}
