@file:OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)

package app.lemo.android.ui

import app.lemo.android.ui.theme.AccentPill
import app.lemo.android.ui.theme.BackdropSource
import app.lemo.android.ui.theme.GlassSurface
import app.lemo.android.ui.theme.LocalBackdrop
import app.lemo.android.ui.theme.backdropSource
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import android.Manifest
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.lemo.android.data.LinkState
import app.lemo.android.protocol.SessionSummary
import app.lemo.android.service.BackgroundAlerts

/** Inicio: estado de la conexión, avisos y conversaciones (más reciente primero). */
@Composable
fun SessionsScreen(vm: AppViewModel) {
    val ui by vm.sessions.collectAsStateWithLifecycle()
    val config by vm.config.collectAsStateWithLifecycle()
    val link by vm.link.collectAsStateWithLifecycle()
    val approvals by vm.approvals.collectAsStateWithLifecycle()
    val alerts by vm.backgroundAlerts.collectAsStateWithLifecycle()

    var brainOpen by remember { mutableStateOf(false) }
    if (brainOpen) BrainDialog(vm, ui.brain) { brainOpen = false }
    var floatingOpen by remember { mutableStateOf(false) }
    if (floatingOpen) FloatingDialog(vm) { floatingOpen = false }
    var menuOpen by remember { mutableStateOf(false) }
    var confirmForget by remember { mutableStateOf(false) }
    var toDelete by remember { mutableStateOf<SessionSummary?>(null) }
    var batteryHelp by remember { mutableStateOf(false) }
    val hostName = config?.hostName?.takeIf { it.isNotBlank() } ?: "el portátil"
    val context = LocalContext.current
    val listSource = remember { BackdropSource() }
    val behind = LocalBackdrop.current

    // Respuesta del permiso de notificaciones: sin él no hay avisos, así que el ajuste queda apagado.
    val notificationPermission = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            vm.setBackgroundAlerts(true)
            if (!BackgroundAlerts.batteryUnrestricted(context)) batteryHelp = true
        } else {
            vm.setBackgroundAlerts(false)
            vm.showMessage("Sin permiso de notificaciones Lemo no puede avisarte. Puedes darlo en los ajustes del móvil.")
        }
    }

    // Activa los avisos: pide el permiso de notificaciones si hace falta (Android 13+).
    fun enableAlerts() {
        if (BackgroundAlerts.notificationsAllowed(context)) {
            vm.setBackgroundAlerts(true)
            if (!BackgroundAlerts.batteryUnrestricted(context)) batteryHelp = true
        } else {
            notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    // Primera vez con portátil emparejado: los avisos vienen activados por defecto (con el permiso).
    val alertsDecided = alerts != null
    LaunchedEffect(config?.hostId, alertsDecided) {
        if (config != null && !alertsDecided) enableAlerts()
    }

    Box(modifier = Modifier.fillMaxSize()) {
        Column(modifier = Modifier.fillMaxSize()) {
            // Cabecera: Lemo, estado de la conexión y menú.
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .statusBarsPadding()
                    .padding(start = 20.dp, end = 8.dp, top = 12.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                LemoAvatar(size = 48.dp, busy = link is LinkState.Connecting)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text("Lemo", style = MaterialTheme.typography.headlineSmall)
                    LinkChip(link, hostName)
                }
                Box {
                    IconButton(onClick = { menuOpen = true }) {
                        Icon(Icons.Filled.MoreVert, contentDescription = "Más opciones")
                    }
                    DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                        config?.let {
                            DropdownMenuItem(
                                text = {
                                    Text(
                                        "${it.address}:${it.port}",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                },
                                onClick = {},
                                enabled = false,
                            )
                        }
                        DropdownMenuItem(
                            text = { Text("IA del portátil") },
                            onClick = { menuOpen = false; brainOpen = true },
                        )
                        DropdownMenuItem(
                            text = { Text("Lemo flotante") },
                            onClick = { menuOpen = false; floatingOpen = true },
                        )
                        DropdownMenuItem(
                            text = { Text("Avisos con la app cerrada") },
                            trailingIcon = { Switch(checked = alerts == true, onCheckedChange = null) },
                            onClick = {
                                menuOpen = false
                                if (alerts == true) vm.setBackgroundAlerts(false) else enableAlerts()
                            },
                        )
                        DropdownMenuItem(
                            text = { Text("Olvidar este portátil") },
                            onClick = {
                                menuOpen = false
                                confirmForget = true
                            },
                        )
                    }
                }
            }

            // La lista va dentro de un LazyColumn también cuando está vacía, para que "tirar para refrescar" funcione.
            // Los avisos van arriba del todo: si aparecen con la lista en reposo, la lista sube para que se vean
            // (un LazyColumn conserva el elemento visible y dejaría el aviso nuevo fuera de la pantalla).
            val listState = rememberLazyListState()
            val bannerKey = Pair(
                ui.brain?.configured == false,
                approvals.values.firstOrNull { it.sessionId.isNotEmpty() }?.id,
            )
            LaunchedEffect(bannerKey) {
                if ((bannerKey.first || bannerKey.second != null) && listState.firstVisibleItemIndex <= 2) {
                    listState.animateScrollToItem(0)
                }
            }
            PullToRefreshBox(
                isRefreshing = ui.refreshing,
                onRefresh = vm::refreshAll,
                modifier = Modifier.weight(1f),
            ) {
                LazyColumn(
                    state = listState,
                    modifier = Modifier.fillMaxSize().backdropSource(listSource),
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 112.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    // Aviso del cerebro: el host no tiene una IA conectada todavía.
                    ui.brain?.takeIf { !it.configured }?.let { brain ->
                        item(key = "brain") {
                            Banner(
                                title = "Falta conectar la IA",
                                text = brain.reason?.takeIf { it.isNotBlank() }
                                    ?: "Lemo en $hostName no tiene una IA conectada. En tu PC: Ajustes → IA → Cerebro en el portátil.",
                                icon = { Icon(Icons.Filled.Info, contentDescription = null, modifier = Modifier.size(18.dp)) },
                                container = MaterialTheme.colorScheme.secondaryContainer,
                                content = MaterialTheme.colorScheme.onSecondaryContainer,
                            )
                        }
                    }

                    // Permisos pendientes en alguna conversación: toca para verla.
                    approvals.values.firstOrNull { it.sessionId.isNotEmpty() }?.let { approval ->
                        item(key = "approval") {
                            Banner(
                                title = if (approval.isHandoff) "Lemo necesita tu ayuda" else "Lemo pide permiso",
                                text = if (approval.isHandoff) "Toca para hacerlo en la pantalla del portátil." else "Toca para ver la conversación y responder.",
                                icon = { Icon(Icons.Filled.Lock, contentDescription = null, modifier = Modifier.size(18.dp)) },
                                container = if (approval.isHandoff) MaterialTheme.colorScheme.tertiaryContainer else MaterialTheme.colorScheme.primaryContainer,
                                content = if (approval.isHandoff) MaterialTheme.colorScheme.onTertiaryContainer else MaterialTheme.colorScheme.onPrimaryContainer,
                                onClick = {
                                    if (approval.isHandoff) vm.openRemoteScreen(approval.sessionId) else vm.openChat(approval.sessionId)
                                },
                            )
                        }
                    }

                    // Tareas programadas del portátil (lista, historial y capturas).
                    item(key = "tasks") {
                        TasksEntry(onClick = vm::openTasks)
                    }
                    item(key = "remote") {
                        RemoteEntry(onClick = { vm.openRemoteScreen() })
                    }

                    if (ui.items.isNotEmpty()) {
                        item(key = "heading") {
                            Text(
                                "Conversaciones",
                                style = MaterialTheme.typography.labelLarge,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(start = 4.dp, top = 8.dp, bottom = 2.dp),
                            )
                        }
                    } else {
                        item(key = "empty") {
                            when {
                                ui.error != null -> ErrorState(ui.error.orEmpty(), onRetry = vm::refreshAll)
                                ui.loaded -> EmptyState(hostName)
                            }
                        }
                    }
                    items(ui.items, key = { it.id }) { session ->
                        SessionRow(
                            session = session,
                            onClick = { vm.openChat(session.id) },
                            onLongClick = { toDelete = session },
                        )
                    }
                }
            }
        }

        // El botón es de cristal líquido: dobla la cuadrícula y las conversaciones que pasan por debajo.
        CompositionLocalProvider(LocalBackdrop provides behind + listSource) {
            AccentPill(
                text = "Nueva conversación",
                onClick = { vm.openChat(null) },
                icon = { Icon(Icons.Filled.Add, contentDescription = null) },
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .navigationBarsPadding()
                    .padding(20.dp),
            )
        }
    }

    toDelete?.let { session ->
        AlertDialog(
            onDismissRequest = { toDelete = null },
            title = { Text("¿Borrar esta conversación?") },
            text = {
                Text(
                    "«${session.title.ifBlank { "Conversación" }}» se borrará del portátil y de los dispositivos " +
                        "que la sincronizan. No se puede deshacer.",
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    vm.deleteSession(session.id)
                    toDelete = null
                }) { Text("Borrar", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { toDelete = null }) { Text("Cancelar") } },
        )
    }

    if (batteryHelp) {
        AlertDialog(
            onDismissRequest = { batteryHelp = false },
            title = { Text("Avisos con la app cerrada") },
            text = {
                Text(
                    "Para que los avisos lleguen con Lemo cerrado, permite que Lemo funcione sin restricciones de batería. " +
                        "En Xiaomi, Redmi o POCO activa también «Inicio automático» para Lemo " +
                        "(Ajustes → Aplicaciones → Lemo).",
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    batteryHelp = false
                    BackgroundAlerts.openBatterySettings(context)
                }) { Text("Abrir ajustes") }
            },
            dismissButton = { TextButton(onClick = { batteryHelp = false }) { Text("Ahora no") } },
        )
    }

    if (confirmForget) {
        AlertDialog(
            onDismissRequest = { confirmForget = false },
            title = { Text("¿Olvidar este portátil?") },
            text = {
                Text("Este móvil dejará de estar emparejado. Para volver a conectarlo necesitarás un código nuevo de Lemo en tu PC.")
            },
            confirmButton = {
                TextButton(onClick = {
                    confirmForget = false
                    vm.forgetHost()
                }) { Text("Olvidar", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmForget = false }) { Text("Cancelar") } },
        )
    }
}

/** «● Conectado a antix» / «● Conectando…» / «● Sin conexión · reintento en 5 s». */
@Composable
private fun LinkChip(link: LinkState, hostName: String) {
    val (dot, text) = when (link) {
        LinkState.Live -> MaterialTheme.colorScheme.primary to "Conectado a $hostName"
        LinkState.Connecting -> MaterialTheme.colorScheme.outline to "Conectando con $hostName…"
        is LinkState.Retrying -> MaterialTheme.colorScheme.error to "Sin conexión · reintento en ${link.seconds} s"
        else -> MaterialTheme.colorScheme.outline to hostName
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(8.dp).clip(CircleShape).background(dot))
        Spacer(Modifier.width(6.dp))
        Text(
            text,
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun Banner(
    title: String,
    text: String,
    icon: @Composable () -> Unit,
    container: Color,
    content: Color,
    onClick: (() -> Unit)? = null,
) {
    val shape = RoundedCornerShape(22.dp)
    val body: @Composable () -> Unit = {
        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.Top) {
            icon()
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.titleSmall)
                Spacer(Modifier.height(2.dp))
                Text(text, style = MaterialTheme.typography.bodyMedium)
            }
            if (onClick != null) {
                Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null)
            }
        }
    }
    // Cristal teñido del color del aviso; el texto usa el color «on» para leerse sobre la aurora.
    GlassSurface(
        onClick = onClick,
        shape = shape,
        tint = container.copy(alpha = 0.85f),
        elevation = 6.dp,
        contentColor = content,
        modifier = Modifier.fillMaxWidth(),
    ) { body() }
}

@Composable
private fun SessionRow(session: SessionSummary, onClick: () -> Unit, onLongClick: () -> Unit) {
    // Fila plana (sin cápsula) separada de la anterior por una línea, para no confundirla con los
    // botones de cristal de «Tareas programadas» y «Pantalla del portátil».
    val line = MaterialTheme.colorScheme.outline.copy(alpha = 0.45f)
    val gap = with(androidx.compose.ui.platform.LocalDensity.current) { 4.dp.toPx() }
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .drawBehind { drawLine(line, Offset(0f, -gap), Offset(size.width, -gap), strokeWidth = 1.dp.toPx()) }
            .combinedClickable(onClick = onClick, onLongClick = onLongClick, onLongClickLabel = "Borrar"),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 4.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(
                    text = session.title.ifBlank { "Conversación" },
                    style = MaterialTheme.typography.titleMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = "${relativeTime(session.updatedAt)} · ${messageCount(session.messageCount)}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Icon(
                Icons.AutoMirrored.Filled.KeyboardArrowRight,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.outline,
            )
        }
    }
}

@Composable
private fun EmptyState(hostName: String) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 56.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        LemoAvatar(size = 96.dp)
        Spacer(Modifier.height(16.dp))
        Text("Aún no hay conversaciones", style = MaterialTheme.typography.titleLarge, textAlign = TextAlign.Center)
        Spacer(Modifier.height(6.dp))
        Text(
            "Lo que hables con Lemo aquí o en tu PC aparecerá en esta lista. Lemo trabaja desde $hostName.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
    }
}

@Composable
private fun ErrorState(message: String, onRetry: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 56.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            message,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.error,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(12.dp))
        TextButton(onClick = onRetry) { Text("Reintentar") }
    }
}

private fun messageCount(n: Int): String = if (n == 1) "1 mensaje" else "$n mensajes"

/** «ahora», «hace 5 min», «hace 3 h», «ayer», «hace 4 días» o la fecha («12 dic»). */
private fun relativeTime(millis: Long): String {
    if (millis <= 0L) return "sin fecha"
    val diff = System.currentTimeMillis() - millis
    val min = diff / 60_000
    return when {
        min < 1 -> "ahora"
        min < 60 -> "hace $min min"
        min < 24 * 60 -> "hace ${min / 60} h"
        min < 48 * 60 -> "ayer"
        min < 7 * 24 * 60 -> "hace ${min / (24 * 60)} días"
        else -> java.text.SimpleDateFormat("d MMM", java.util.Locale.forLanguageTag("es-CO")).format(java.util.Date(millis)).trimEnd('.')
    }
}
