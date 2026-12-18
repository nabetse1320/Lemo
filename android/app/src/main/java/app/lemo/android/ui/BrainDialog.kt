package app.lemo.android.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.lemo.android.net.LemoException
import app.lemo.android.protocol.BrainModel
import app.lemo.android.protocol.BrainStatus
import kotlinx.coroutines.launch

private fun effortLabel(value: String) = when (value) {
    "auto" -> "Automático"
    "none" -> "Sin razonamiento"
    "minimal" -> "Mínimo"
    "low" -> "Bajo"
    "medium" -> "Medio"
    "high" -> "Alto"
    "xhigh" -> "Muy alto"
    "max" -> "Máximo"
    else -> value
}

private val CONTEXT_CHOICES = listOf(16_000L, 32_000L, 64_000L, 100_000L, 128_000L, 200_000L, 256_000L, 400_000L, 500_000L, 1_000_000L)

/** 16k · 1M · 1,05M */
private fun tokensLabel(tokens: Long): String = when {
    tokens >= 1_000_000 -> (if (tokens % 1_000_000 == 0L) (tokens / 1_000_000).toString()
        else String.format(java.util.Locale("es"), "%.2f", tokens / 1_000_000.0).trimEnd('0').trimEnd(',')) + "M"
    tokens >= 1000 -> (tokens / 1000).toString() + "k"
    else -> tokens.toString()
}

@Composable
private fun Selector(current: String, choices: List<Pair<String, String>>, enabled: Boolean, select: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        OutlinedButton(onClick = { open = true }, enabled = enabled, modifier = Modifier.fillMaxWidth()) {
            Text(current, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            Text("▾")
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            choices.forEach { (id, label) ->
                DropdownMenuItem(text = { Text(label) }, onClick = { open = false; select(id) })
            }
        }
    }
}

@Composable
fun BrainDialog(vm: AppViewModel, status: BrainStatus?, dismiss: () -> Unit) {
    LaunchedEffect(Unit) { vm.refreshBrain() }
    val ai = status?.ai
    if (ai == null || ai.providers.isEmpty()) {
        AlertDialog(onDismissRequest = dismiss, title = { Text("IA del portátil") },
            text = { Text(when {
                status == null -> "Esperando conexión con el portátil…"
                ai == null -> "Actualiza Lemo Host en el portátil para cambiar la IA desde aquí."
                else -> "Conecta un proveedor al portátil desde el PC."
            }) }, confirmButton = { TextButton(onClick = dismiss) { Text("Cerrar") } })
        return
    }
    val scope = rememberCoroutineScope()
    var selected by remember { mutableStateOf(status.provider) }
    val provider = ai.providers.firstOrNull { it.id == selected } ?: ai.providers.first()
    var model by remember(provider.id) { mutableStateOf(provider.model) }
    var effort by remember(provider.id) {
        mutableStateOf(if (provider.id == status.provider) ai.effort else provider.effort)
    }
    var models by remember(provider.id) { mutableStateOf(emptyList<BrainModel>()) }
    var loading by remember(provider.id) { mutableStateOf(true) }
    var warning by remember(provider.id) { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var saving by remember { mutableStateOf(false) }
    var picking by remember { mutableStateOf(false) }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(provider.id, attempt) {
        loading = true
        warning = null
        try {
            models = vm.brainModels(provider.id).distinctBy { it.id }
            if (models.isEmpty()) warning = "Sin modelos publicados. Escribe el identificador."
        } catch (e: LemoException) {
            warning = e.message
        } finally {
            loading = false
        }
    }
    val levels = models.find { it.id == model.trim() }?.efforts ?: provider.efforts
    val activeEffort = effort.takeIf { it in levels } ?: "auto"
    fun apply(reset: Boolean) {
        saving = true
        error = null
        scope.launch {
            try {
                vm.selectBrain(if (reset) null else provider.id, model.trim(), activeEffort)
                dismiss()
            } catch (e: LemoException) {
                error = e.message
            } finally {
                saving = false
            }
        }
    }
    AlertDialog(
        onDismissRequest = { if (!saving) dismiss() },
        title = { Text("IA del portátil") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Se aplicará a los próximos mensajes y tareas de todas las conversaciones del portátil.")
                Text("Proveedor", style = MaterialTheme.typography.labelLarge)
                Selector(provider.label, ai.providers.map {
                    val suffix = if (status.connectedProviders?.contains(it.id) == true) " · Guardado" else ""
                    it.id to (it.label + suffix)
                }, !saving) {
                    selected = it
                    error = null
                }
                OutlinedTextField(value = model, onValueChange = { model = it; effort = "auto"; error = null },
                    singleLine = true, label = { Text("Modelo") }, enabled = !saving, modifier = Modifier.fillMaxWidth())
                if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
                else if (models.isNotEmpty()) {
                    TextButton(onClick = { picking = true }, enabled = !saving) { Text("Elegir modelo (" + models.size + ")") }
                }
                warning?.let {
                    Text(it, style = MaterialTheme.typography.bodySmall)
                    TextButton(onClick = { attempt++ }, enabled = !saving) { Text("Volver a consultar") }
                }
                Text("Razonamiento", style = MaterialTheme.typography.labelLarge)
                if (levels.isEmpty()) Text("Sin niveles configurables", style = MaterialTheme.typography.bodySmall)
                else Selector(effortLabel(activeEffort), (listOf("auto") + levels).map { it to effortLabel(it) }, !saving && !loading) {
                    effort = it
                    error = null
                }
                val limitNow = ai.contextLimit
                val max = ai.contextMax ?: 0L
                if (limitNow != null && max > 0) {
                    Text("Tamaño del contexto", style = MaterialTheme.typography.labelLarge)
                    var limit by remember { mutableLongStateOf(limitNow) }
                    val choices = (CONTEXT_CHOICES.filter { it < max } + listOfNotNull(limit.takeIf { it in 1 until max }))
                        .distinct().sorted()
                    val current = if (limit in 1 until max) tokensLabel(limit) + " tokens" else "Máximo del modelo (" + tokensLabel(max) + ")"
                    Selector(current, listOf("0" to "Máximo del modelo (" + tokensLabel(max) + ")") +
                        choices.map { it.toString() to tokensLabel(it) + " tokens" }, !saving) { picked ->
                        val tokens = picked.toLong()
                        val before = limit
                        limit = tokens
                        scope.launch {
                            try {
                                vm.setBrainContextLimit(tokens)
                            } catch (e: LemoException) {
                                limit = before
                                error = e.message
                            }
                        }
                    }
                    Text("Con un tope menor Lemo resume antes la conversación y cada mensaje gasta menos tokens. Nunca pasa del máximo del modelo.",
                        style = MaterialTheme.typography.bodySmall)
                }
                Text("Para añadir proveedores, abre Ajustes → IA → Cerebro en el portátil desde el PC.",
                    style = MaterialTheme.typography.bodySmall)
                if (ai.override) TextButton(onClick = { apply(true) }, enabled = !saving) { Text("Volver a los ajustes del PC") }
                error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            }
        },
        confirmButton = {
            Button(onClick = { apply(false) }, enabled = !saving && !loading && model.isNotBlank()) {
                Text(if (saving) "Guardando…" else "Aplicar")
            }
        },
        dismissButton = { TextButton(onClick = dismiss, enabled = !saving) { Text("Cancelar") } },
    )
    if (picking) {
        var query by remember { mutableStateOf("") }
        val filtered = models.filter { it.id.contains(query, true) || it.label.contains(query, true) }
        AlertDialog(onDismissRequest = { picking = false }, title = { Text("Elegir modelo") },
            text = {
                Column {
                    OutlinedTextField(query, { query = it }, label = { Text("Buscar") }, singleLine = true)
                    if (filtered.isEmpty()) Text("Sin coincidencias")
                    LazyColumn(Modifier.heightIn(max = 360.dp)) {
                        items(filtered, key = { it.id }) { item ->
                            DropdownMenuItem(text = {
                                Column {
                                    Text(item.label)
                                    if (item.label != item.id) Text(item.id, style = MaterialTheme.typography.bodySmall)
                                }
                            }, onClick = {
                                if (model != item.id) effort = "auto"
                                model = item.id
                                picking = false
                                error = null
                            })
                        }
                    }
                }
            },
            confirmButton = { TextButton(onClick = { picking = false }) { Text("Cerrar") } })
    }
}
