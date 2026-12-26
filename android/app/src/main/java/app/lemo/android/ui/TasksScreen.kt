@file:OptIn(ExperimentalMaterial3Api::class)

package app.lemo.android.ui

import app.lemo.android.ui.theme.GlassSurface
import androidx.activity.compose.BackHandler
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.DateRange
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.lemo.android.protocol.Bot
import app.lemo.android.protocol.ScheduledTask
import app.lemo.android.protocol.TaskRun
import app.lemo.android.protocol.TaskRunShot
import app.lemo.android.protocol.describe
import app.lemo.android.protocol.describeEvery
import app.lemo.android.protocol.relativeWhen

// Pantallas «Tareas» (lista) y detalle de una tarea con su historial de ejecuciones y capturas.
// Las tareas se crean hablando con Lemo; aquí se ven, se pausan, se ejecutan al momento o se borran.

private val OkGreen = Color(0xFF2E9E5B)
private val EXAMPLES = listOf(
    "Todos los días a las 8 resúmeme las noticias de tecnología.",
    "Cada lunes a las 9 revisa el precio de los vuelos a Medellín y avísame si baja.",
    "Mañana a las 3 de la tarde recuérdame llamar al banco.",
    "Avísame si se cae mi web ejemplo.com.",
)

private fun now(): Long = System.currentTimeMillis()

/** «Próxima: hoy 08:00», «Vigilando · cada 15 min», «Ejecutándose ahora…», «Hecha» o «En pausa». */
private fun nextText(t: ScheduledTask): String = when {
    t.running -> "Ejecutándose ahora…"
    t.enabled && t.schedule.kind == "watch" ->
        t.watch?.error?.let { "No puede mirar: $it" } ?: listOfNotNull("Vigilando", t.schedule.describeEvery()).joinToString(" · ")
    t.enabled && t.nextRunAt != null -> "Próxima: ${relativeWhen(t.nextRunAt, now())}"
    (t.schedule.kind == "once" || t.schedule.once == true) && t.lastRunAt != null -> "Hecha"
    else -> "En pausa"
}

@Composable
private fun nextColor(t: ScheduledTask) = when {
    t.running -> MaterialTheme.colorScheme.primary
    t.enabled && t.watch?.error != null -> MaterialTheme.colorScheme.error
    else -> MaterialTheme.colorScheme.onSurface
}

/** Una vigilancia sin instrucción: no hay nada que ejecutar, solo avisa cuando pasa algo. */
private fun onlyNotifies(t: ScheduledTask): Boolean = t.schedule.kind == "watch" && t.prompt.isBlank()

/** De quién es. Las de Lemo no lo dicen. */
@Composable
private fun TaskOwner(bot: Bot) = Text(
    "La hace ${bot.name}",
    style = MaterialTheme.typography.bodySmall,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
    maxLines = 1,
    overflow = TextOverflow.Ellipsis,
)

private fun statusLabel(status: String): String = when (status) {
    "running" -> "En curso"
    "ok" -> "Bien"
    "error" -> "Falló"
    "skipped" -> "No se hizo"
    else -> status
}

@Composable
private fun statusColor(status: String): Color = when (status) {
    "ok" -> OkGreen
    "error" -> MaterialTheme.colorScheme.error
    "running" -> MaterialTheme.colorScheme.primary
    else -> MaterialTheme.colorScheme.outline
}

private fun durationText(ms: Long): String {
    val s = maxOf(1L, Math.round(ms / 1000.0))
    if (s < 60) return "$s s"
    val m = Math.round(s / 60.0)
    if (m < 60) return "$m min"
    return if (m % 60 == 0L) "${m / 60} h" else "${m / 60} h ${m % 60} min"
}

/** Cabecera con «atrás», título y subtítulo, como la del chat. */
@Composable
private fun TopBar(title: String, subtitle: String?, onBack: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .statusBarsPadding()
            .padding(start = 4.dp, end = 16.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = onBack) {
            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Volver")
        }
        Spacer(Modifier.width(4.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.headlineSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (!subtitle.isNullOrBlank()) {
                Text(
                    subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Lista de tareas

@Composable
fun TasksScreen(vm: AppViewModel) {
    val ui by vm.tasks.collectAsStateWithLifecycle()
    val bots by vm.bots.collectAsStateWithLifecycle()
    BackHandler(onBack = vm::goBack)

    Column(Modifier.fillMaxSize()) {
        TopBar("Tareas", "Se ejecutan en el portátil aunque el PC esté apagado", vm::goBack)
        PullToRefreshBox(
            isRefreshing = ui.loading && ui.loaded,
            onRefresh = vm::refreshTasks,
            modifier = Modifier.weight(1f),
        ) {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 32.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                when {
                    ui.items.isNotEmpty() -> items(ui.items, key = { it.id }) { task ->
                        TaskRow(
                            task = task,
                            owner = bots?.find { it.bot.id == task.bot }?.bot,
                            busy = task.id in ui.busyIds,
                            onClick = { vm.openTaskDetail(task.id) },
                            onToggle = { vm.setTaskEnabled(task.id, it) },
                        )
                    }
                    ui.error != null -> item(key = "error") { TasksMessage("No se pudieron cargar", ui.error.orEmpty(), vm::refreshTasks) }
                    ui.loaded -> item(key = "empty") { TasksEmpty(onExample = vm::startWith) }
                    else -> item(key = "loading") { TasksMessage(null, "Cargando las tareas…", null) }
                }
                if (ui.items.isNotEmpty()) {
                    item(key = "hint") {
                        Text(
                            "Para crear o cambiar una tarea, pídeselo a Lemo en una conversación.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 12.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun TaskRow(task: ScheduledTask, owner: Bot?, busy: Boolean, onClick: () -> Unit, onToggle: (Boolean) -> Unit) {
    val dim = if (task.enabled || task.running) 1f else 0.6f
    // Las de «una vez» ya hechas no se pueden reactivar (habría que pedir otra fecha a Lemo).
    val canToggle = !busy && !(task.schedule.kind == "once" && !task.enabled && task.lastRunAt != null)
    GlassSurface(
        onClick = onClick,
        shape = MaterialTheme.shapes.large,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(start = 12.dp, end = 12.dp, top = 12.dp, bottom = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            LemoAvatar(52.dp, look = owner?.look ?: LEMO_LOOK, busy = task.running, modifier = Modifier.alpha(dim))
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f).alpha(dim), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(task.title.ifBlank { "Tarea" }, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(task.schedule.describe(), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (owner != null) TaskOwner(owner)
                Text(
                    nextText(task),
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = if (task.running) FontWeight.SemiBold else FontWeight.Normal,
                    color = nextColor(task),
                )
                val last = task.lastStatus
                if (task.lastRunAt != null && last != null) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        StatusDot(last, 7.dp)
                        Spacer(Modifier.width(6.dp))
                        Text(
                            "Última: ${relativeWhen(task.lastRunAt, now())} · ${statusLabel(last).lowercase()}",
                            style = MaterialTheme.typography.bodySmall,
                            color = if (last == "ok") MaterialTheme.colorScheme.onSurfaceVariant else statusColor(last),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
            Spacer(Modifier.width(8.dp))
            Switch(
                checked = task.enabled,
                onCheckedChange = onToggle,
                enabled = canToggle,
                modifier = Modifier.semantics {
                    contentDescription = if (task.enabled) "Pausar «${task.title}»" else "Activar «${task.title}»"
                },
            )
        }
    }
}

@Composable
private fun TasksEmpty(onExample: (String) -> Unit) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 48.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        LemoAvatar(size = 116.dp, modifier = Modifier.bobbing())
        Spacer(Modifier.height(16.dp))
        Text("Aún no tienes tareas", style = MaterialTheme.typography.titleLarge, textAlign = TextAlign.Center)
        Spacer(Modifier.height(6.dp))
        Text(
            "Pídeselas a Lemo en una conversación. Toca un ejemplo para empezar:",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(12.dp))
        for (ex in EXAMPLES) {
            GlassSurface(
                onClick = { onExample(ex) },
                shape = RoundedCornerShape(16.dp),
                modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
            ) {
                Text(ex, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp))
            }
        }
    }
}

@Composable
private fun TasksMessage(title: String?, text: String, onRetry: (() -> Unit)?) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 48.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (title != null) {
            Text(title, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
            Spacer(Modifier.height(4.dp))
        }
        Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
        if (onRetry != null) {
            Spacer(Modifier.height(12.dp))
            OutlinedButton(onClick = onRetry) { Text("Reintentar") }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Detalle e historial

@Composable
fun TaskDetailScreen(vm: AppViewModel) {
    val ui by vm.taskDetail.collectAsStateWithLifecycle()
    val list by vm.tasks.collectAsStateWithLifecycle()
    val bots by vm.bots.collectAsStateWithLifecycle()
    val task = ui.task
    val busy = ui.taskId in list.busyIds
    var confirmDelete by remember { mutableStateOf(false) }
    var viewer by remember { mutableStateOf<Pair<TaskRun, Int>?>(null) }
    BackHandler(onBack = vm::goBack)

    Column(Modifier.fillMaxSize()) {
        TopBar(task?.title?.ifBlank { "Tarea" } ?: "Tarea", task?.schedule?.describe(), vm::goBack)
        PullToRefreshBox(
            isRefreshing = ui.loading && ui.loaded && ui.runs.none { it.status == "running" },
            onRefresh = vm::refreshTaskDetail,
            modifier = Modifier.weight(1f),
        ) {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 32.dp),
            ) {
                if (task != null) {
                    item(key = "summary") {
                        TaskSummaryCard(
                            task = task,
                            owner = bots?.find { it.bot.id == task.bot }?.bot,
                            busy = busy,
                            onToggle = { vm.setTaskEnabled(task.id, it) },
                            onRun = { vm.runTaskNow(task.id) },
                            onDelete = { confirmDelete = true },
                        )
                    }
                }
                item(key = "heading") {
                    Text(
                        "Historial",
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(start = 4.dp, top = 20.dp, bottom = 8.dp),
                    )
                }
                when {
                    ui.runs.isNotEmpty() -> itemsIndexed(ui.runs, key = { _, r -> r.id }) { i, run ->
                        RunItem(
                            vm = vm,
                            run = run,
                            last = i == ui.runs.lastIndex,
                            expanded = ui.expandedRunId == run.id,
                            onToggle = { vm.toggleRun(run.id) },
                            onShot = { n -> viewer = run to n },
                            onOpenChat = { id -> vm.openSessionFromTask(id) },
                        )
                    }
                    ui.error != null -> item(key = "error") { TasksMessage(null, ui.error.orEmpty(), vm::refreshTaskDetail) }
                    ui.loaded -> item(key = "empty") {
                        Text(
                            if (task?.schedule?.kind == "watch") {
                                "Aún no ha pasado nada. Te avisaré en cuanto ocurra."
                            } else {
                                "Aún no se ha ejecutado. Pulsa «Ejecutar ahora» para probarla."
                            },
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(start = 4.dp, top = 4.dp),
                        )
                    }
                    else -> item(key = "loading") {
                        Text(
                            "Cargando el historial…",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(start = 4.dp, top = 4.dp),
                        )
                    }
                }
            }
        }
    }

    if (confirmDelete && task != null) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text("¿Borrar esta tarea?") },
            text = { Text("«${task.title}» dejará de ejecutarse y se borrará su historial. Su conversación se conserva.") },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = false
                    vm.deleteTask(task.id)
                }) { Text("Borrar", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text("Cancelar") } },
        )
    }

    viewer?.let { (run, index) ->
        ShotViewer(vm = vm, run = run, initial = index, onClose = { viewer = null })
    }
}

@Composable
private fun TaskSummaryCard(
    task: ScheduledTask,
    owner: Bot?,
    busy: Boolean,
    onToggle: (Boolean) -> Unit,
    onRun: () -> Unit,
    onDelete: () -> Unit,
) {
    val canToggle = !busy && !(task.schedule.kind == "once" && !task.enabled && task.lastRunAt != null)
    GlassSurface(
        shape = RoundedCornerShape(20.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(
                        nextText(task),
                        style = MaterialTheme.typography.titleMedium,
                        color = nextColor(task),
                    )
                    Spacer(Modifier.height(2.dp))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(
                            Icons.Filled.Notifications,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.size(14.dp),
                        )
                        Spacer(Modifier.width(4.dp))
                        Text(
                            when {
                                onlyNotifies(task) -> "Solo te avisa, sin usar la IA"
                                task.notify == "always" -> "Te avisa siempre"
                                else -> "Te avisa si hay algo que contar"
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (owner != null) {
                        Spacer(Modifier.height(2.dp))
                        TaskOwner(owner)
                    }
                }
                Switch(
                    checked = task.enabled,
                    onCheckedChange = onToggle,
                    enabled = canToggle,
                    modifier = Modifier.semantics { contentDescription = if (task.enabled) "Pausar la tarea" else "Activar la tarea" },
                )
            }
            if (task.prompt.isNotBlank()) {
                Spacer(Modifier.height(12.dp))
                Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceVariant, modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(horizontal = 12.dp, vertical = 10.dp)) {
                        Text("Lo que hace", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Spacer(Modifier.height(2.dp))
                        Text(task.prompt, style = MaterialTheme.typography.bodyMedium, maxLines = 6, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
            Spacer(Modifier.height(14.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                if (!onlyNotifies(task)) {
                    Button(
                        onClick = onRun,
                        enabled = !busy && !task.running,
                        modifier = Modifier.weight(1f).height(46.dp),
                    ) {
                        Icon(Icons.Filled.PlayArrow, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(if (task.running) "Ejecutándose…" else "Ejecutar ahora")
                    }
                }
                OutlinedButton(onClick = onDelete, enabled = !busy, modifier = Modifier.height(46.dp)) {
                    Icon(Icons.Filled.Delete, contentDescription = null, modifier = Modifier.size(18.dp), tint = MaterialTheme.colorScheme.error)
                    Spacer(Modifier.width(6.dp))
                    Text("Borrar", color = MaterialTheme.colorScheme.error)
                }
            }
        }
    }
}

@Composable
private fun StatusDot(status: String, size: androidx.compose.ui.unit.Dp) {
    val color = statusColor(status)
    if (status == "running") {
        val pulse by rememberInfiniteTransition(label = "pulse").animateFloat(
            initialValue = 1f,
            targetValue = 0.35f,
            animationSpec = infiniteRepeatable(tween(700), RepeatMode.Reverse),
            label = "alpha",
        )
        Box(Modifier.size(size).alpha(pulse).clip(CircleShape).background(color))
    } else if (status == "skipped") {
        Box(Modifier.size(size).clip(CircleShape).border(1.5.dp, color, CircleShape))
    } else {
        Box(Modifier.size(size).clip(CircleShape).background(color))
    }
}

/** Una ejecución en la línea de tiempo: punto, estado, resumen, capturas y pasos. */
@Composable
private fun RunItem(
    vm: AppViewModel,
    run: TaskRun,
    last: Boolean,
    expanded: Boolean,
    onToggle: () -> Unit,
    onShot: (Int) -> Unit,
    onOpenChat: (String) -> Unit,
) {
    val lineColor = MaterialTheme.colorScheme.outlineVariant
    // La raya de la línea de tiempo se dibuja detrás de la fila (la fila lleva un LazyRow, que no
    // admite medidas intrínsecas, así que no se puede usar fillMaxHeight en una columna aparte).
    Row(
        Modifier
            .fillMaxWidth()
            .drawBehind {
                if (!last) {
                    val x = 5.5.dp.toPx()
                    drawLine(lineColor, Offset(x, 22.dp.toPx()), Offset(x, size.height), strokeWidth = 1.dp.toPx())
                }
            },
    ) {
        Box(Modifier.width(22.dp).padding(top = 6.dp)) { StatusDot(run.status, 11.dp) }
        Column(
            Modifier
                .weight(1f)
                .padding(bottom = if (last) 4.dp else 18.dp)
                .clip(RoundedCornerShape(12.dp))
                .clickable(onClick = onToggle, onClickLabel = if (expanded) "Ver menos" else "Ver más")
                .animateContentSize()
                .padding(horizontal = 4.dp, vertical = 2.dp),
        ) {
            val bits = buildList {
                add(relativeWhen(run.startedAt, now()))
                if (run.trigger == "manual") add("a mano")
                if (run.endedAt != null && run.status != "skipped") add(durationText(run.endedAt - run.startedAt))
                if (run.notified) add("te avisó")
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(statusLabel(run.status), style = MaterialTheme.typography.titleSmall, color = statusColor(run.status))
                Text(
                    " · " + bits.joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
            }
            val text = run.summary.ifBlank {
                if (run.status == "running") run.actions.lastOrNull()?.let { "$it…" } ?: "Empezando…" else ""
            }
            if (text.isNotEmpty()) {
                Spacer(Modifier.height(3.dp))
                Text(
                    text,
                    style = MaterialTheme.typography.bodyMedium,
                    maxLines = if (expanded) Int.MAX_VALUE else 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (run.shots.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    itemsIndexed(run.shots, key = { _, s -> s.n }) { i, shot ->
                        ShotThumb(vm, run, shot, onClick = { onShot(i) })
                    }
                }
            }
            if (expanded) {
                if (run.actions.isNotEmpty()) {
                    Spacer(Modifier.height(8.dp))
                    Text("Pasos", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    run.actions.forEachIndexed { i, a ->
                        Text(
                            "${i + 1}. $a",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(top = 2.dp),
                        )
                    }
                }
                run.sessionId?.takeIf { it.isNotBlank() }?.let { id ->
                    TextButton(onClick = { onOpenChat(id) }, contentPadding = PaddingValues(horizontal = 0.dp)) {
                        Text("Abrir conversación")
                        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, modifier = Modifier.size(18.dp))
                    }
                }
            } else if (run.actions.isNotEmpty() || run.sessionId != null) {
                Text(
                    if (run.actions.isEmpty()) "Toca para ver más" else "${run.actions.size} ${if (run.actions.size == 1) "paso" else "pasos"} · toca para ver más",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.outline,
                    modifier = Modifier.padding(top = 4.dp),
                )
            }
        }
    }
}

@Composable
private fun rememberShot(vm: AppViewModel, run: TaskRun, n: Int): ImageBitmap? {
    val bitmap by produceState<ImageBitmap?>(null, run.taskId, run.id, n) {
        value = vm.loadShot(run.taskId, run.id, n)
    }
    return bitmap
}

@Composable
private fun ShotThumb(vm: AppViewModel, run: TaskRun, shot: TaskRunShot, onClick: () -> Unit) {
    val bitmap = rememberShot(vm, run, shot.n)
    Box(
        Modifier
            .size(width = 112.dp, height = 63.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(8.dp))
            .clickable(onClick = onClick, onClickLabel = "Ver captura")
            .semantics { contentDescription = shot.label.ifBlank { "Captura" } },
    ) {
        bitmap?.let {
            Image(it, contentDescription = null, contentScale = ContentScale.Crop, alignment = Alignment.TopCenter, modifier = Modifier.fillMaxSize())
        }
    }
}

/** Capturas de una ejecución a pantalla completa; se pasa de una a otra deslizando. */
@Composable
private fun ShotViewer(vm: AppViewModel, run: TaskRun, initial: Int, onClose: () -> Unit) {
    val pager = rememberPagerState(initialPage = initial) { run.shots.size }
    Dialog(
        onDismissRequest = onClose,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        Box(Modifier.fillMaxSize().background(Color(0xFF080C12))) {
            HorizontalPager(state = pager, modifier = Modifier.fillMaxSize()) { page ->
                val shot = run.shots[page]
                val bitmap = rememberShot(vm, run, shot.n)
                Box(Modifier.fillMaxSize().padding(horizontal = 8.dp, vertical = 72.dp), contentAlignment = Alignment.Center) {
                    if (bitmap != null) {
                        Image(bitmap, contentDescription = shot.label.ifBlank { "Captura" }, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxWidth())
                    } else {
                        Text("Cargando…", color = Color(0xFFC9D4E2))
                    }
                }
            }
            IconButton(
                onClick = onClose,
                modifier = Modifier.align(Alignment.TopEnd).statusBarsPadding().padding(8.dp),
            ) {
                Icon(Icons.Filled.Close, contentDescription = "Cerrar", tint = Color.White)
            }
            val shot = run.shots.getOrNull(pager.currentPage)
            Column(
                Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 20.dp, vertical = 16.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    shot?.label?.ifBlank { null } ?: "Captura",
                    color = Color.White,
                    style = MaterialTheme.typography.titleSmall,
                    textAlign = TextAlign.Center,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    "${shot?.let { relativeWhen(it.at, now()) }.orEmpty()} · ${pager.currentPage + 1} de ${run.shots.size}",
                    color = Color(0xFF9FB0C4),
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
    }
}

