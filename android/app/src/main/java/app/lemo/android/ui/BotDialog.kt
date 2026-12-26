package app.lemo.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.text.KeyboardOptions
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.lemo.android.net.LemoException
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.geometry.Offset
import app.lemo.android.protocol.FACES
import app.lemo.android.protocol.faceFor
import app.lemo.android.ui.theme.LookTheme
import app.lemo.android.protocol.BOT_COLORS
import app.lemo.android.protocol.BOT_EFFORTS
import app.lemo.android.protocol.Bot
import app.lemo.android.protocol.BrainModel
import app.lemo.android.protocol.Group
import app.lemo.android.protocol.MAX_BOT_INSTRUCTIONS
import app.lemo.android.protocol.MAX_BOT_NAME

private const val SAME = "El mismo que Lemo"

/** El color de un bot («#rrggbb»). */
internal fun botColor(hex: String): Color =
    hex.removePrefix("#").takeIf { it.length == 6 }?.toLongOrNull(16)?.let { Color(0xFF000000 or it) } ?: Color.Gray

/** Lo que dice la caja de escribir vacía. */
internal fun writeTo(bot: Bot?, group: Group?): String = when {
    group != null -> "Escribe al grupo…"
    bot != null -> "Escribe a ${bot.name}…"
    else -> "Pídele algo a Lemo…"
}

@Composable
internal fun BotDot(color: String, size: Dp = 10.dp, modifier: Modifier = Modifier) {
    Box(modifier.size(size).clip(CircleShape).background(botColor(color)))
}

/** La ficha de un bot: crearlo (id vacío), cambiarlo o borrarlo. */
@Composable
fun BotDialog(vm: AppViewModel, bot: Bot, onDismiss: () -> Unit) {
    val sessions by vm.sessions.collectAsStateWithLifecycle()
    val providers = sessions.brain?.ai?.providers.orEmpty()
    var name by rememberSaveable { mutableStateOf(bot.name) }
    var job by rememberSaveable { mutableStateOf(bot.instructions) }
    var color by rememberSaveable { mutableStateOf(bot.color) }
    var face by rememberSaveable { mutableStateOf(faceFor(bot)) }
    var provider by rememberSaveable { mutableStateOf(bot.provider) }
    var model by rememberSaveable { mutableStateOf(bot.model.orEmpty()) }
    var effort by rememberSaveable { mutableStateOf(bot.effort) }
    var models by remember { mutableStateOf(emptyList<BrainModel>()) }
    var picking by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    val form = rememberFormState(onDismiss)

    LaunchedEffect(provider) {
        models = emptyList()
        val id = provider ?: return@LaunchedEffect
        // Sin la lista se puede escribir igual.
        models = try { vm.brainModels(id).distinctBy { it.id } } catch (e: LemoException) { emptyList() }
    }

    // La ficha se ve ya con su color.
    LookTheme(Look(face, color)) { FormDialog(
        title = if (bot.id.isEmpty()) "Nuevo bot" else "Editar bot",
        form = form,
        ready = name.isNotBlank() && job.isNotBlank(),
        onSave = {
            val own = model.trim().takeIf { provider != null && it.isNotEmpty() }
            vm.saveBot(
                bot.copy(
                    name = name, instructions = job, color = color, face = face, provider = provider, model = own, effort = effort,
                    vision = models.find { it.id == own }?.vision ?: bot.vision.takeIf { own == bot.model && provider == bot.provider },
                ),
            )
        },
        onDismiss = onDismiss,
    ) {
        Box(Modifier.fillMaxWidth().height(176.dp).stage(Look(face, color), MaterialTheme.shapes.extraLarge, Offset(0.5f, 0.7f)), contentAlignment = Alignment.Center) {
            LemoAvatar(142.dp, look = Look(face, color), modifier = Modifier.bobbing())
        }
        LookPicker(face, color, own = bot.color, enabled = !form.saving, onFace = { face = it }, onColor = { color = it })
        OutlinedTextField(
            value = name,
            onValueChange = { name = it.take(MAX_BOT_NAME) },
            label = { Text("Nombre") },
            singleLine = true,
            enabled = !form.saving,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = job,
            onValueChange = { job = it.take(MAX_BOT_INSTRUCTIONS) },
            label = { Text("Su trabajo") },
            placeholder = { Text("Llevas mis facturas. Cuando te pase una, apunta la fecha, el proveedor y el importe, y avísame si falta algo.") },
            supportingText = { Text("Qué hace, cómo debe hacerlo y qué no debe hacer. Lo tiene presente siempre.") },
            minLines = 5,
            enabled = !form.saving,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            modifier = Modifier.fillMaxWidth().heightIn(min = 140.dp),
        )
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("Quién le da la IA", style = MaterialTheme.typography.labelLarge)
            // El que ya tenía, aunque este portátil no lo tenga conectado.
            val known = providers.map { it.id to it.label } + listOfNotNull(bot.provider?.takeIf { id -> providers.none { it.id == id } }?.let { it to it })
            val same = "La misma que Lemo"
            Selector(known.find { it.first == provider }?.second ?: same, listOf("" to same) + known, !form.saving) { id ->
                if (id.ifEmpty { null } != provider) model = ""
                provider = id.ifEmpty { null }
            }
            Text(
                "Con una propia, si un equipo no la tiene conectada, el bot no contesta ahí.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (provider != null) {
            Column {
                OutlinedTextField(
                    value = model,
                    onValueChange = { model = it },
                    label = { Text("Modelo") },
                    placeholder = { Text(providers.find { it.id == provider }?.model.orEmpty()) },
                    singleLine = true,
                    enabled = !form.saving,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (models.isNotEmpty()) {
                    TextButton(onClick = { picking = true }, enabled = !form.saving) { Text("Elegir modelo (${models.size})") }
                }
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("Razonamiento", style = MaterialTheme.typography.labelLarge)
            Selector(effort?.let(::effortLabel) ?: SAME, listOf("" to SAME) + BOT_EFFORTS.map { it to effortLabel(it) }, !form.saving) {
                effort = it.ifEmpty { null }
            }
        }
        if (bot.id.isNotEmpty()) {
            TextButton(onClick = { confirmDelete = true }, enabled = !form.saving) {
                Text("Borrar bot", color = MaterialTheme.colorScheme.error)
            }
        }
    } }
    if (picking) ModelPicker(models, onPick = { model = it.id }, onDismiss = { picking = false })
    if (confirmDelete) DeleteBotDialog(bot.name, onDelete = { form.run { vm.deleteBot(bot.id) } }, onDismiss = { confirmDelete = false })
}

/** Su color y su cara. Las caras se enseñan ya con el color elegido. */
@Composable
private fun LookPicker(face: String, color: String, own: String, enabled: Boolean, onFace: (String) -> Unit, onColor: (String) -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().selectableGroup()) {
        (BOT_COLORS + own).distinct().forEachIndexed { i, option ->
            val ring = if (option == color) scheme.onSurface else Color.Transparent
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .weight(1f)
                    .height(48.dp)
                    .clip(CircleShape)
                    .selectable(selected = option == color, enabled = enabled, role = Role.RadioButton) { onColor(option) }
                    .semantics { contentDescription = "Color ${i + 1}" },
            ) {
                Box(Modifier.size(36.dp).border(2.dp, ring, CircleShape))
                BotDot(option, size = 26.dp)
            }
        }
    }
    Column(Modifier.fillMaxWidth().selectableGroup(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        FACES.chunked(4).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                row.forEach { option ->
                    val chosen = option.id == face
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        modifier = Modifier
                            .weight(1f)
                            .clip(MaterialTheme.shapes.medium)
                            .background(if (chosen) scheme.primaryContainer else Color.Transparent)
                            .border(2.dp, if (chosen) scheme.primary else Color.Transparent, MaterialTheme.shapes.medium)
                            .selectable(selected = chosen, enabled = enabled, role = Role.RadioButton) { onFace(option.id) }
                            .padding(vertical = 8.dp),
                    ) {
                        LemoAvatar(56.dp, look = Look(option.id, color))
                        Text(option.label, style = MaterialTheme.typography.labelMedium, maxLines = 1)
                    }
                }
            }
        }
    }
}

@Composable
internal fun DeleteBotDialog(name: String, onDelete: () -> Unit, onDismiss: () -> Unit) = ConfirmDelete(
    title = "¿Borrar el bot «$name»?",
    text = "Se borran también su conversación, su diario, lo que recuerda y sus tareas, en el portátil, en el PC y en este móvil. No se puede deshacer.",
    onDelete = onDelete,
    onDismiss = onDismiss,
)
