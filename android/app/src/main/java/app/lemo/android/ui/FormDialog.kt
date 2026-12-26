package app.lemo.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import app.lemo.android.net.LemoException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** Guardar o borrar desde una ficha: mientras tanto no se toca nada y, si sale bien, se cierra. */
internal class FormState(private val scope: CoroutineScope, private val onDone: () -> Unit) {
    var saving by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    fun run(change: suspend () -> Unit) {
        saving = true
        error = null
        scope.launch {
            try {
                change()
                onDone()
            } catch (e: LemoException) {
                error = e.message
            } finally {
                saving = false
            }
        }
    }
}

@Composable
internal fun rememberFormState(onDone: () -> Unit): FormState {
    val scope = rememberCoroutineScope()
    val done by rememberUpdatedState(onDone)
    return remember { FormState(scope) { done() } }
}

/** Ficha a pantalla completa, con «Guardar» arriba. */
@Composable
internal fun FormDialog(
    title: String,
    form: FormState,
    /** Ya se puede guardar. */
    ready: Boolean,
    onSave: suspend () -> Unit,
    onDismiss: () -> Unit,
    content: @Composable ColumnScope.() -> Unit,
) {
    Dialog(
        onDismissRequest = { if (!form.saving) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        // La ficha es otra ventana: sus iconos de la barra de estado van aparte.
        val window = (LocalView.current.parent as? DialogWindowProvider)?.window
        val light = MaterialTheme.colorScheme.surface.luminance() > 0.5f
        SideEffect {
            window?.let { WindowCompat.getInsetsController(it, it.decorView).isAppearanceLightStatusBars = light }
        }
        Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
            Column(Modifier.safeDrawingPadding()) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = onDismiss, enabled = !form.saving) { Icon(Icons.Filled.Close, contentDescription = "Cancelar") }
                    Text(title, style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f).padding(start = 4.dp))
                    TextButton(onClick = { form.run(onSave) }, enabled = !form.saving && ready) { Text(if (form.saving) "Guardando…" else "Guardar") }
                }
                Column(
                    Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    form.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                    content()
                }
            }
        }
    }
}

@Composable
internal fun ConfirmDelete(title: String, text: String, onDelete: () -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = { Text(text) },
        confirmButton = {
            TextButton(onClick = {
                onDismiss()
                onDelete()
            }) { Text("Borrar", color = MaterialTheme.colorScheme.error) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancelar") } },
    )
}
