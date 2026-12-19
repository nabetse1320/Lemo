package app.lemo.android.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.lemo.android.ui.theme.GlassSurface

/** Llamada en curso: estado («Te escucho…», «Pensando…»), «Interrumpir» mientras Lemo habla y «Colgar». */
@Composable
fun CallBar(call: CallUi, onInterrupt: () -> Unit, onHangUp: () -> Unit) {
    if (!call.active) return
    GlassSurface(
        shape = RoundedCornerShape(18.dp),
        tint = MaterialTheme.colorScheme.primary.copy(alpha = 0.14f),
        liquid = false,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(start = 14.dp, end = 6.dp, top = 4.dp, bottom = 4.dp)) {
            Column(Modifier.weight(1f)) {
                Text(
                    "En llamada · ${call.status}",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.primary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (call.heard.isNotBlank()) {
                    Text(
                        call.heard,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (call.speaking) TextButton(onClick = onInterrupt) { Text("Interrumpir") }
            Spacer(Modifier.width(4.dp))
            FilledTonalButton(
                onClick = onHangUp,
                colors = ButtonDefaults.filledTonalButtonColors(
                    containerColor = MaterialTheme.colorScheme.errorContainer,
                    contentColor = MaterialTheme.colorScheme.onErrorContainer,
                ),
            ) {
                Text("Colgar")
            }
        }
    }
}
