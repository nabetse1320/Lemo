package app.lemo.android.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import app.lemo.android.protocol.dayLabel
import kotlinx.coroutines.flow.first

// Conversación principal: las líneas entre días, y los días anteriores que se cargan al subir.

/** «── Hoy ──». Tocarla ofrece borrar ese día, si se puede desde aquí. */
@Composable
internal fun DayLine(day: String, onDelete: ((String) -> Unit)?) {
    val colors = MaterialTheme.colorScheme
    val label = dayLabel(day, System.currentTimeMillis())
    var menuOpen by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        HorizontalDivider(Modifier.weight(1f), color = colors.outline.copy(alpha = 0.22f))
        Box {
            Surface(
                onClick = { menuOpen = true },
                enabled = onDelete != null,
                shape = RoundedCornerShape(50),
                color = Color.Transparent,
                contentColor = colors.onSurfaceVariant,
            ) {
                Text(
                    label.replaceFirstChar { it.uppercase() },
                    style = MaterialTheme.typography.labelMedium,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp).semantics { heading() },
                )
            }
            LemoMenu(menuOpen, onDismiss = { menuOpen = false }) {
                MenuItem("Borrar este día", Icons.Filled.Delete) { menuOpen = false; onDelete?.invoke(day) }
            }
        }
        HorizontalDivider(Modifier.weight(1f), color = colors.outline.copy(alpha = 0.22f))
    }
}

@Composable
internal fun DeleteDayDialog(day: String, onDelete: () -> Unit, onDismiss: () -> Unit) {
    val label = dayLabel(day, System.currentTimeMillis())
    val which = when (label) {
        "Hoy" -> "de hoy"
        "Ayer" -> "de ayer"
        else -> "del $label"
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("¿Borrar los mensajes $which?") },
        text = { Text("Se borran del portátil, del PC y de este móvil. No se puede deshacer.") },
        confirmButton = {
            TextButton(onClick = {
                onDismiss()
                onDelete()
            }) { Text("Borrar", color = MaterialTheme.colorScheme.error) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancelar") } },
    )
}

/** Al subir hasta cerca del principio, los días anteriores se cargan solos. `older` null = no hay más. */
@Composable
internal fun LoadOlderDays(list: LazyListState, older: String?, load: () -> Unit) {
    val action by rememberUpdatedState(load)
    LaunchedEffect(list, older) {
        if (older == null) return@LaunchedEffect
        // Si falla no insiste: se reintenta al bajar y volver a subir.
        while (true) {
            snapshotFlow { list.lastScrolledBackward && list.canScrollForward && list.firstVisibleItemIndex <= 3 }.first { it }
            action()
            snapshotFlow { list.firstVisibleItemIndex > 3 }.first { it }
        }
    }
}
