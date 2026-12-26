package app.lemo.android.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext

/** Lo que se le da a un TextField: `value` y `onValueChange`. `text` es lo que se ve. */
class SyncedText(val value: TextFieldValue, val onValueChange: (TextFieldValue) -> Unit) {
    val text: String get() = value.text
}

/** Campo cuya verdad es `source` (ver FieldText.kt). `onChange` debe actualizarla en el acto. */
@Composable
fun <T> rememberSyncedText(source: StateFlow<T>, text: (T) -> String, onChange: (String) -> Unit): SyncedText {
    val change by rememberUpdatedState(onChange)
    var shown by remember(source) { mutableStateOf(text(source.value).let { TextFieldValue(it, TextRange(it.length)) }) }
    val sync = remember(source) {
        FieldSync(
            initial = shown,
            text = { it.text },
            adopt = { old, now ->
                val next = adoptText(FieldText(old.text, old.selection.start, old.selection.end), now)
                // Sin composición: el teclado vuelve a empezar sobre el texto nuevo.
                TextFieldValue(next.text, TextRange(next.start, next.end))
            },
            current = { text(source.value) },
            onChange = { change(it) },
            show = { shown = it },
        )
    }
    LaunchedEffect(sync) {
        // Inmediato: cada cambio se ve en el acto. Si no, dos seguidos se fundirían (p. ej. escribir y
        // vaciar al enviar) y el flujo, que solo avisa de valores distintos, no diría nada.
        withContext(Dispatchers.Main.immediate) { source.collect { sync.sync() } }
    }
    return SyncedText(shown, sync::edit)
}
