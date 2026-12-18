package app.lemo.android.ui

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.lemo.android.ui.theme.GlassSurface
import app.lemo.android.voice.SpeakState

/** Mientras Lemo lee en voz alta: «Saltar» pasa al siguiente mensaje y «Silenciar» deja de leer. */
@Composable
fun SpeechBar(state: SpeakState, onSkip: () -> Unit, onMute: () -> Unit) {
    if (!state.speaking) return
    GlassSurface(
        shape = RoundedCornerShape(16.dp),
        tint = MaterialTheme.colorScheme.primary.copy(alpha = 0.10f),
        liquid = false,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 2.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(start = 14.dp, end = 4.dp)) {
            Text(
                if (state.queued > 0) "Lemo está leyendo (${state.queued} más)" else "Lemo está leyendo",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onSkip) { Text("Saltar") }
            TextButton(onClick = onMute) { Text("Silenciar") }
        }
    }
}
