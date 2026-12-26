package app.lemo.android.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import app.lemo.android.protocol.isBotId

/** «[Zumbi] Usa Laravel» → «Zumbi: Usa Laravel». */
internal fun memoryLine(text: String): String {
    val project = Regex("^\\[([^\\]]+)] ").find(text) ?: return text
    val name = project.groupValues[1]
    // Los de un bot llevan su id, y solo salen en su conversación: no hace falta decirlo.
    return (if (isBotId(name)) "" else "$name: ") + text.substring(project.range.last + 1)
}

internal fun memoriesTitle(count: Int, undo: UndoState): String = when (undo) {
    UndoState.DONE -> if (count == 1) "Recuerdo olvidado" else "Recuerdos olvidados"
    else -> if (count == 1) "Guardé un recuerdo" else "Guardé $count recuerdos"
}

/** Al recargar la conversación, lo que aún se puede deshacer sigue donde estaba. */
internal fun keepMemories(old: List<ChatItem>, new: List<ChatItem>): List<ChatItem> {
    val result = new.toMutableList()
    old.forEachIndexed { i, card ->
        if (card !is ChatItem.Memories || card.undo == UndoState.DONE) return@forEachIndexed
        val after = old.drop(i).count { it is ChatItem.User }
        val users = result.indices.filter { result[it] is ChatItem.User }
        result.add(if (after == 0) result.size else users.getOrElse(users.size - after) { 0 }, card)
    }
    return result
}

/** Recuerdos que Lemo guardó por su cuenta: se enseñan enteros y se pueden deshacer. */
@Composable
fun MemoriesCard(item: ChatItem.Memories, onUndo: (Long) -> Unit) {
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surface.copy(alpha = 0.72f),
        contentColor = MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(start = 14.dp, end = 14.dp, top = 10.dp, bottom = if (item.undo == UndoState.DONE) 10.dp else 2.dp)) {
            Text(
                memoriesTitle(item.items.size, item.undo),
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
            if (item.undo != UndoState.DONE) {
                item.items.forEach { memory ->
                    Text(
                        "• " + memoryLine(memory.text),
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.padding(top = 4.dp),
                    )
                }
                TextButton(
                    onClick = { onUndo(item.key) },
                    enabled = item.undo == UndoState.READY,
                    contentPadding = PaddingValues(0.dp),
                ) { Text("Deshacer") }
            }
        }
    }
}
