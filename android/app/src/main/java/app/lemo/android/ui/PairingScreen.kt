package app.lemo.android.ui

import app.lemo.android.ui.theme.GlassSurface
import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import app.lemo.android.PortraitCaptureActivity
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.lemo.android.protocol.PAIR_CODE_LENGTH
import app.lemo.android.protocol.fingerprintShort
import app.lemo.android.protocol.normalizePairCode

/**
 * Emparejamiento: lo normal es escanear el QR del PC. Como alternativa, a mano en dos pasos:
 * dirección del portátil (y su huella) y código de 8 caracteres.
 */
@Composable
fun PairingScreen(vm: AppViewModel) {
    val ui by vm.pairing.collectAsStateWithLifecycle()
    val address = rememberSyncedText(vm.pairing, { it.address }, vm::onAddressChange)
    val code = rememberSyncedText(vm.pairing, { it.code }, vm::onCodeChange)
    val busy = ui.probing || ui.pairing
    val codeReady = normalizePairCode(code.text).length == PAIR_CODE_LENGTH
    val probe = ui.probe
    val context = LocalContext.current

    val scanLauncher = rememberLauncherForActivityResult(ScanContract()) { result ->
        // Cancelar el escáner devuelve contents null: no hace nada.
        result.contents?.let(vm::onPairLinkText)
    }
    val cameraLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
            scanLauncher.launch(lemoScanOptions())
        } else {
            vm.showMessage("Necesitamos la cámara para leer el QR. También puedes escribir la dirección y el código.")
        }
    }

    Box(
        modifier = Modifier.fillMaxSize(),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(
            modifier = Modifier
                .widthIn(max = 520.dp)
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
                .imePadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 24.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Column(Modifier.fillMaxWidth().padding(top = 12.dp, bottom = 8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                LemoAvatar(size = 156.dp, modifier = Modifier.bobbing(7.dp), busy = busy, description = "Lemo")
                Spacer(Modifier.height(18.dp))
                Text(
                    "Conecta Lemo con tu portátil",
                    style = MaterialTheme.typography.headlineSmall,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    "El móvil usa el Lemo que corre en tu portátil: las mismas conversaciones y la misma memoria que en tu PC.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
            }

            WideButton(
                text = "Escanear código QR",
                loading = ui.pairing,
                enabled = !busy,
                onClick = {
                    val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                        PackageManager.PERMISSION_GRANTED
                    if (granted) {
                        scanLauncher.launch(lemoScanOptions())
                    } else {
                        cameraLauncher.launch(Manifest.permission.CAMERA)
                    }
                },
            )
            if (ui.pairing) {
                Text(
                    "Emparejando…",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            Text(
                "Si no puedes escanear, escribe la dirección y el código a mano.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth(),
            )

            StepCard(number = 1, title = "Dirección del portátil", done = probe != null) {
                OutlinedTextField(
                    value = address.value,
                    onValueChange = address.onValueChange,
                    placeholder = { Text("192.168.1.20") },
                    supportingText = { Text("Aparece en tu PC, en Ajustes → Dispositivos → Emparejar un móvil.") },
                    singleLine = true,
                    enabled = !busy,
                    shape = RoundedCornerShape(14.dp),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false, imeAction = ImeAction.Go),
                    keyboardActions = KeyboardActions(onGo = { vm.probeHost() }),
                    modifier = Modifier.fillMaxWidth(),
                )
                if (probe == null) {
                    Spacer(Modifier.height(4.dp))
                    WideButton(
                        text = "Buscar el portátil",
                        loading = ui.probing,
                        enabled = !busy && address.text.isNotBlank(),
                        onClick = vm::probeHost,
                    )
                }
            }

            if (probe != null) {
                StepCard(number = 2, title = "Huella y código", done = false) {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = MaterialTheme.colorScheme.surfaceVariant,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                probe.hostName.ifBlank { probe.address.host },
                                style = MaterialTheme.typography.titleSmall,
                            )
                            Text(
                                fingerprintShort(probe.fingerprint),
                                style = MaterialTheme.typography.titleMedium,
                                fontFamily = FontFamily.Monospace,
                                color = MaterialTheme.colorScheme.primary,
                            )
                            Text(
                                "Debe coincidir con la huella que muestra Lemo en tu PC. Si no coincide, no sigas.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    Spacer(Modifier.height(6.dp))
                    OutlinedTextField(
                        value = code.value,
                        onValueChange = code.onValueChange,
                        placeholder = {
                            Text(
                                "XXXX-XXXX",
                                style = CodeStyle,
                                color = MaterialTheme.colorScheme.outline.copy(alpha = 0.6f),
                                modifier = Modifier.fillMaxWidth(),
                                textAlign = TextAlign.Center,
                            )
                        },
                        singleLine = true,
                        enabled = !ui.pairing,
                        shape = RoundedCornerShape(14.dp),
                        textStyle = CodeStyle.copy(textAlign = TextAlign.Center),
                        keyboardOptions = KeyboardOptions(
                            capitalization = KeyboardCapitalization.Characters,
                            // Password: el teclado no ofrece sugerencias ni autocorrige el código (sin
                            // VisualTransformation el texto se sigue viendo).
                            keyboardType = KeyboardType.Password,
                            autoCorrectEnabled = false,
                            imeAction = ImeAction.Done,
                        ),
                        keyboardActions = KeyboardActions(onDone = { if (codeReady) vm.pairHost() }),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(Modifier.height(4.dp))
                    WideButton(
                        text = "Emparejar",
                        loading = ui.pairing,
                        enabled = codeReady && !ui.pairing,
                        onClick = vm::pairHost,
                    )
                }
            }

            ui.error?.let {
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.errorContainer,
                    contentColor = MaterialTheme.colorScheme.onErrorContainer,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(Modifier.padding(14.dp), verticalAlignment = Alignment.Top) {
                        Icon(Icons.Filled.Warning, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(10.dp))
                        Text(it, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
        }
    }
}

/** Escáner solo de QR, sin pitido y con la pantalla fija en vertical (PortraitCaptureActivity). */
private fun lemoScanOptions(): ScanOptions = ScanOptions()
    .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
    .setPrompt("Apunta al código QR de Lemo en tu PC")
    .setBeepEnabled(false)
    .setOrientationLocked(true)
    .setCaptureActivity(PortraitCaptureActivity::class.java)

private val CodeStyle = TextStyle(
    fontFamily = FontFamily.Monospace,
    fontWeight = FontWeight.SemiBold,
    fontSize = 22.sp,
    letterSpacing = 3.sp,
)

/** Paso numerado del emparejamiento. */
@Composable
private fun StepCard(number: Int, title: String, done: Boolean, content: @Composable () -> Unit) {
    GlassSurface(
        shape = RoundedCornerShape(22.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    Modifier
                        .size(26.dp)
                        .clip(CircleShape)
                        .background(if (done) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.primaryContainer),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        if (done) "✓" else number.toString(),
                        style = MaterialTheme.typography.labelLarge,
                        color = if (done) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onPrimaryContainer,
                    )
                }
                Spacer(Modifier.width(10.dp))
                Text(title, style = MaterialTheme.typography.titleMedium)
            }
            content()
        }
    }
}

@Composable
private fun WideButton(text: String, loading: Boolean, enabled: Boolean, onClick: () -> Unit) {
    Button(
        onClick = onClick,
        enabled = enabled,
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier.fillMaxWidth().height(50.dp),
    ) {
        if (loading) {
            CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
        } else {
            Text(text)
        }
    }
}
