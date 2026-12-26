package app.lemo.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.lemo.android.protocol.SearchResult
import kotlinx.coroutines.flow.StateFlow

/** Cabecera del buscador: atrás, la caja y vaciar. */
@Composable
fun SearchBar(search: StateFlow<SearchUi>, onQuery: (String) -> Unit, onClose: () -> Unit) {
    val field = rememberSyncedText(search, { it.query }, onQuery)
    val focus = remember { FocusRequester() }
    val focusManager = LocalFocusManager.current
    // Al volver de un resultado no se reabre el teclado.
    LaunchedEffect(Unit) { if (field.text.isEmpty()) focus.requestFocus() }
    Row(
        modifier = Modifier.fillMaxWidth().statusBarsPadding().padding(start = 4.dp, end = 4.dp, top = 12.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = onClose) {
            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Cerrar el buscador")
        }
        TextField(
            value = field.value,
            onValueChange = field.onValueChange,
            placeholder = { Text("Buscar en las conversaciones") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { focusManager.clearFocus() }),
            colors = TextFieldDefaults.colors(
                focusedContainerColor = Color.Transparent,
                unfocusedContainerColor = Color.Transparent,
                focusedIndicatorColor = Color.Transparent,
                unfocusedIndicatorColor = Color.Transparent,
            ),
            trailingIcon = {
                if (field.text.isNotEmpty()) {
                    IconButton(onClick = { onQuery("") }) { Icon(Icons.Filled.Close, contentDescription = "Vaciar la búsqueda") }
                }
            },
            modifier = Modifier.weight(1f).focusRequester(focus),
        )
    }
}

@Composable
fun SearchResults(search: SearchUi, onOpen: (SearchResult) -> Unit, modifier: Modifier = Modifier) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(modifier.fillMaxSize().imePadding()) {
        if (search.searching) LinearProgressIndicator(Modifier.fillMaxWidth())
        LazyColumn(
            modifier = Modifier.fillMaxSize().navigationBarsPadding(),
            contentPadding = PaddingValues(start = 20.dp, end = 20.dp, bottom = 24.dp),
        ) {
            if (search.localOnly && search.query.isNotBlank()) {
                item(key = "local") {
                    Text(
                        "Solo en las conversaciones guardadas en el móvil.",
                        style = MaterialTheme.typography.labelMedium,
                        color = muted,
                        modifier = Modifier.padding(vertical = 6.dp),
                    )
                }
            }
            if (search.results.isEmpty() && !search.searching && search.query.isNotBlank()) {
                item(key = "none") {
                    Text("No encontré nada.", style = MaterialTheme.typography.bodyMedium, color = muted, modifier = Modifier.padding(vertical = 24.dp))
                }
            }
            items(search.results, key = { it.id }) { result -> SearchRow(result, search.query, onClick = { onOpen(result) }) }
        }
    }
}

@Composable
private fun SearchRow(result: SearchResult, query: String, onClick: () -> Unit) {
    val snippet = remember(result.snippet, query) { cleanSnippet(result.snippet, query) }
    Column(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Text(
            result.title.ifBlank { "Conversación" },
            style = MaterialTheme.typography.titleMedium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (snippet.isNotEmpty()) {
            Text(snippet, style = MaterialTheme.typography.bodyMedium, maxLines = 3, overflow = TextOverflow.Ellipsis)
        }
        Text(relativeTime(result.updatedAt), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    HorizontalDivider()
}
