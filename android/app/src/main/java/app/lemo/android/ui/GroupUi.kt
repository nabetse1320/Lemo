package app.lemo.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AssistChip
import androidx.compose.material3.AssistChipDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.lemo.android.protocol.Bot
import app.lemo.android.protocol.EVERYONE
import app.lemo.android.protocol.Group
import app.lemo.android.protocol.MAIN_TITLE
import app.lemo.android.protocol.MAX_GROUP_INSTRUCTIONS
import app.lemo.android.protocol.MAX_GROUP_NAME
import app.lemo.android.protocol.MAX_MEMBERS
import app.lemo.android.protocol.MIN_MEMBERS
import app.lemo.android.protocol.REPLIES_ALL
import app.lemo.android.protocol.REPLIES_NAMED
import app.lemo.android.protocol.Who
import app.lemo.android.protocol.isBotId
import app.lemo.android.protocol.membersOf
import app.lemo.android.protocol.mentionAt

/** Quién dice ese mensaje de un grupo. null si no hace falta decirlo: lo anterior también es suyo. */
internal fun List<ChatItem>.nameAt(index: Int): Who? =
    (get(index) as? ChatItem.Lemo)?.who?.takeIf { it.id != (getOrNull(index - 1) as? ChatItem.Lemo)?.who?.id }

/** Al escribir @, a quién se llama en un grupo o de qué bot se habla en cualquier otra conversación. */
@Composable
internal fun MentionBar(input: SyncedText, bots: List<Bot>, group: Group?, chatId: String?) {
    val caret = input.value.selection.takeIf { it.collapsed }?.start ?: return
    val members = remember(bots, group, chatId) { group?.membersOf(bots) ?: bots.filterNot { it.id == chatId } }
    val also = if (group != null) EVERYONE else if (isBotId(chatId)) MAIN_TITLE else null
    val mention = remember(input.text, caret, members, also) { mentionAt(input.text, caret, members, also) } ?: return
    LazyRow(contentPadding = PaddingValues(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        items(mention.names) { name ->
            val looks = members.filter { it.name == name }.map { it.look }.ifEmpty { if (group != null) members.map { it.look } else listOf(LEMO_LOOK) }
            AssistChip(
                onClick = {
                    val (text, at) = mention.complete(input.text, caret, name)
                    input.onValueChange(TextFieldValue(text, TextRange(at)))
                },
                label = { Text(name) },
                leadingIcon = { Faces(looks, 26.dp) },
                colors = AssistChipDefaults.assistChipColors(containerColor = MaterialTheme.colorScheme.surface),
            )
        }
    }
}

private val REPLIES = listOf(REPLIES_ALL to "Todos los que tengan algo que decir", REPLIES_NAMED to "Solo el último que habló")

/** La ficha de un grupo: crearlo (id vacío), cambiarlo o borrarlo. */
@Composable
fun GroupDialog(vm: AppViewModel, group: Group, onDismiss: () -> Unit) {
    val list by vm.bots.collectAsStateWithLifecycle()
    val bots = list.orEmpty().map { it.bot }
    var name by rememberSaveable { mutableStateOf(group.name) }
    var about by rememberSaveable { mutableStateOf(group.instructions) }
    var replies by rememberSaveable { mutableStateOf(group.replies) }
    // En el orden en que se eligen, que es en el que hablan.
    var chosen by rememberSaveable { mutableStateOf(group.members) }
    val members = chosen.filter { id -> bots.any { it.id == id } }
    var confirmDelete by remember { mutableStateOf(false) }
    val form = rememberFormState(onDismiss)

    FormDialog(
        title = if (group.id.isEmpty()) "Nuevo grupo" else "Editar grupo",
        form = form,
        ready = name.isNotBlank() && members.size >= MIN_MEMBERS,
        onSave = { vm.saveGroup(group.copy(name = name, members = members, instructions = about, replies = replies)) },
        onDismiss = onDismiss,
    ) {
        OutlinedTextField(
            value = name,
            onValueChange = { name = it.take(MAX_GROUP_NAME) },
            label = { Text("Nombre") },
            singleLine = true,
            enabled = !form.saving,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            modifier = Modifier.fillMaxWidth(),
        )
        Column {
            Text("Bots", style = MaterialTheme.typography.labelLarge)
            for (bot in bots) {
                val at = members.indexOf(bot.id)
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 54.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .toggleable(
                            value = at >= 0,
                            enabled = !form.saving && (at >= 0 || members.size < MAX_MEMBERS),
                            role = Role.Checkbox,
                        ) { on -> chosen = if (on) members + bot.id else members - bot.id },
                ) {
                    Checkbox(checked = at >= 0, onCheckedChange = null, modifier = Modifier.padding(horizontal = 4.dp))
                    Spacer(Modifier.width(10.dp))
                    LemoAvatar(40.dp, look = bot.look)
                    Spacer(Modifier.width(10.dp))
                    Text(bot.name, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                    if (at >= 0) Text("${at + 1}.º", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            Hint("De $MIN_MEMBERS a $MAX_MEMBERS. Hablan en el orden en que los eliges.")
        }
        OutlinedTextField(
            value = about,
            onValueChange = { about = it.take(MAX_GROUP_INSTRUCTIONS) },
            label = { Text("De qué va") },
            placeholder = { Text("Los gastos y las tareas de casa.") },
            supportingText = { Text("Opcional. Lo tienen presente todos.") },
            minLines = 3,
            enabled = !form.saving,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            modifier = Modifier.fillMaxWidth(),
        )
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("Si no nombras a nadie, contesta", style = MaterialTheme.typography.labelLarge)
            Selector((REPLIES.find { it.first == replies } ?: REPLIES.first()).second, REPLIES, !form.saving) { replies = it }
            Hint("Con @ y un nombre contesta ese bot, y con @todos, todos. Cada uno que contesta es otra consulta a la IA.")
        }
        if (group.id.isNotEmpty()) {
            TextButton(onClick = { confirmDelete = true }, enabled = !form.saving) {
                Text("Borrar grupo", color = MaterialTheme.colorScheme.error)
            }
        }
    }
    if (confirmDelete) DeleteGroupDialog(group.name, onDelete = { form.run { vm.deleteGroup(group.id) } }, onDismiss = { confirmDelete = false })
}

@Composable
private fun Hint(text: String) = Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
internal fun DeleteGroupDialog(name: String, onDelete: () -> Unit, onDismiss: () -> Unit) = ConfirmDelete(
    title = "¿Borrar el grupo «$name»?",
    text = "Se borran también su conversación y su diario, en el portátil, en el PC y en este móvil. Sus bots siguen. No se puede deshacer.",
    onDelete = onDelete,
    onDismiss = onDismiss,
)
