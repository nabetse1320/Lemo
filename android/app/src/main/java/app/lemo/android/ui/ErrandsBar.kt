package app.lemo.android.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.lemo.android.protocol.ErrandView
import app.lemo.android.protocol.Notice
import app.lemo.android.ui.theme.GlassSurface

/** Encargos y bots que trabajan para la conversación, encima de la caja de escribir: qué hace cada uno, verlo y detenerlo. */
@Composable
fun ErrandsBar(errands: List<ErrandView>, onOpen: (ErrandView) -> Unit, onStop: (ErrandView) -> Unit, compact: Boolean = false) {
    if (errands.isEmpty()) return
    GlassSurface(
        shape = RoundedCornerShape(20.dp),
        strong = true,
        liquid = false,
        modifier = Modifier.fillMaxWidth().padding(horizontal = if (compact) 8.dp else 12.dp, vertical = 4.dp),
    ) {
        // Con muchos a la vez se desplaza, para no tapar la conversación.
        Column(Modifier.heightIn(max = if (compact) 104.dp else 168.dp).verticalScroll(rememberScrollState())) {
            errands.forEach { errand -> key(errand.id) { ErrandRow(errand, { onOpen(errand) }, { onStop(errand) }) } }
        }
    }
}

@Composable
private fun ErrandRow(errand: ErrandView, onOpen: () -> Unit, onStop: () -> Unit) {
    val asking = errand.state == "asking"
    val what = if (errand.byBot) "lo que hace «${errand.title}»" else "el encargo «${errand.title}»"
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .then(if (errand.linked) Modifier.clickable(onClickLabel = "Ver $what", onClick = onOpen) else Modifier)
            .padding(start = 14.dp),
    ) {
        Box(Modifier.size(16.dp).clearAndSetSemantics {}, contentAlignment = Alignment.Center) {
            when (errand.state) {
                "working" -> CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp)
                else -> Text(
                    when (errand.state) { "asking" -> "!"; "done" -> "✓"; else -> "○" },
                    style = MaterialTheme.typography.labelLarge,
                    color = if (asking) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f).padding(vertical = 8.dp)) {
            Text(errand.title, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                errand.label,
                style = MaterialTheme.typography.labelMedium,
                color = if (asking) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (errand.state == "done") {
            Spacer(Modifier.size(width = 14.dp, height = 48.dp))
        } else {
            IconButton(onClick = onStop) {
                Icon(LemoIcons.Stop, contentDescription = "Detener $what", modifier = Modifier.size(18.dp))
            }
        }
    }
}

/** Un mensaje entre bots más largo se enseña recortado. */
private const val LONG_MESSAGE = 700

/** Resultado de un encargo o de una tarea, o un mensaje entre bots, con el enlace a su conversación. */
@Composable
fun NoticeCard(notice: Notice, onOpen: ((sessionId: String) -> Unit)?) {
    val long = notice.talk && notice.text.length > LONG_MESSAGE
    var all by rememberSaveable { mutableStateOf(false) }
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surface.copy(alpha = 0.72f),
        contentColor = MaterialTheme.colorScheme.onSurface,
        // No lo escribió ni el usuario ni quien contesta.
        border = if (notice.talk) BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)) else null,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(start = 14.dp, end = 14.dp, bottom = 12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.heightIn(min = 44.dp)) {
                Text(notice.kind.icon, Modifier.clearAndSetSemantics {})
                Spacer(Modifier.width(8.dp))
                Column(Modifier.weight(1f)) {
                    Text(notice.name, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    if (notice.end.isNotEmpty()) {
                        Text(
                            notice.end.replaceFirstChar { it.uppercase() },
                            style = MaterialTheme.typography.labelMedium,
                            color = if (notice.end == "sin terminar") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                val id = notice.sessionId
                if (id != null && onOpen != null) {
                    val what = if (notice.talk) "Abrir la conversación de «${notice.title}»" else "Ver «${notice.title}» completo"
                    TextButton(onClick = { onOpen(id) }, modifier = Modifier.semantics { contentDescription = what }) { Text("Ver") }
                }
            }
            Box(if (long && !all) Modifier.heightIn(max = 140.dp).clipToBounds() else Modifier) { ReplyContent(notice.text, false) }
            if (long) TextButton(onClick = { all = !all }) { Text(if (all) "Ver menos" else "Ver todo") }
        }
    }
}
