@file:OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)

package app.lemo.android.ui

import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Face
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.lazy.LazyRow
import java.time.LocalTime
import app.lemo.android.ui.theme.BackdropSource
import app.lemo.android.ui.theme.GlassSurface
import app.lemo.android.ui.theme.LocalBackdrop
import app.lemo.android.ui.theme.backdropSource
import androidx.compose.runtime.CompositionLocalProvider
import android.Manifest
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.compose.BackHandler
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import kotlinx.coroutines.launch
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
import app.lemo.android.data.Offline
import app.lemo.android.net.LemoException
import app.lemo.android.protocol.Bot
import app.lemo.android.protocol.botIn
import app.lemo.android.protocol.Group
import app.lemo.android.protocol.MIN_MEMBERS
import app.lemo.android.protocol.joinNames
import app.lemo.android.protocol.membersOf
import app.lemo.android.protocol.MAIN_ID
import app.lemo.android.protocol.MAIN_TITLE
import app.lemo.android.protocol.SessionSummary
import app.lemo.android.service.BackgroundAlerts

/** Inicio: estado de la conexión, avisos y conversaciones (más reciente primero). */
@Composable
fun SessionsScreen(vm: AppViewModel, listState: LazyListState) {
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
    var botToDelete by remember { mutableStateOf<Bot?>(null) }
    val bots by vm.bots.collectAsStateWithLifecycle()
    var groupToDelete by remember { mutableStateOf<Group?>(null) }
    val groups by vm.groups.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val alertsHelp by vm.alertsHelp.collectAsStateWithLifecycle()
    val hostName = config?.hostName?.takeIf { it.isNotBlank() } ?: "el portátil"
    val context = LocalContext.current
    val listSource = remember { BackdropSource() }
    val behind = LocalBackdrop.current
    val search by vm.search.state.collectAsStateWithLifecycle()
    val offline by vm.offline.collectAsStateWithLifecycle()

    val hasMain by vm.hasMain.collectAsStateWithLifecycle()
    val main = ui.pages.items.find { it.id == MAIN_ID }
    val shown = ui.pages.shown.filterNot { it.id == MAIN_ID }
    val side = Modifier.padding(horizontal = 16.dp)

    BackHandler(enabled = search.open, onBack = vm.search::close)

    // Respuesta del permiso de notificaciones: sin él no hay avisos, así que el ajuste queda apagado.
    val notificationPermission = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            vm.setBackgroundAlerts(true)
        } else {
            vm.setBackgroundAlerts(false)
            vm.showMessage("Sin permiso de notificaciones Lemo no puede avisarte. Puedes darlo en los ajustes del móvil.")
        }
    }

    // Activa los avisos: pide el permiso de notificaciones si hace falta (Android 13+).
    fun enableAlerts() {
        if (BackgroundAlerts.notificationsAllowed(context)) {
            vm.setBackgroundAlerts(true)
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
        if (search.open) Column(modifier = Modifier.fillMaxSize()) {
            SearchBar(vm.search.state, onQuery = vm.search::onQuery, onClose = vm.search::close)
            SearchResults(search, onOpen = { vm.openChat(it.id, it.title) }, modifier = Modifier.weight(1f))
        } else Column(modifier = Modifier.fillMaxSize()) {
            // Cabecera: Lemo, estado de la conexión y menú.
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .statusBarsPadding()
                    .padding(start = 20.dp, end = 8.dp, top = 14.dp, bottom = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(greeting(LocalTime.now().hour), style = MaterialTheme.typography.headlineLarge, maxLines = 1, modifier = Modifier.semantics { heading() })
                    LinkChip(link, hostName)
                }
                IconButton(onClick = vm.search::open) {
                    Icon(Icons.Filled.Search, contentDescription = "Buscar en las conversaciones")
                }
                Box {
                    IconButton(onClick = { menuOpen = true }) {
                        Icon(Icons.Filled.MoreVert, contentDescription = "Más opciones")
                    }
                    LemoMenu(menuOpen, onDismiss = { menuOpen = false }) {
                        config?.let {
                            Text(
                                "${it.address}:${it.port}",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                            )
                        }
                        MenuItem("IA del portátil", Icons.Filled.Settings) { menuOpen = false; brainOpen = true }
                        MenuItem("Lemo flotante", Icons.Filled.Face) { menuOpen = false; floatingOpen = true }
                        MenuItem("Avisos con la app cerrada", Icons.Filled.Notifications, checked = alerts == true) {
                            menuOpen = false
                            if (alerts == true) vm.setBackgroundAlerts(false) else enableAlerts()
                        }
                        MenuItem("Olvidar este portátil", Icons.AutoMirrored.Filled.ExitToApp) {
                            menuOpen = false
                            confirmForget = true
                        }
                    }
                }
            }

            // La lista va dentro de un LazyColumn también cuando está vacía, para que "tirar para refrescar" funcione.
            // Los avisos van arriba del todo: si aparecen con la lista en reposo, la lista sube para que se vean
            // (un LazyColumn conserva el elemento visible y dejaría el aviso nuevo fuera de la pantalla).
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
                onRefresh = vm::pullToRefresh,
                modifier = Modifier.weight(1f),
            ) {
                LazyColumn(
                    state = listState,
                    modifier = Modifier.fillMaxSize().fadeUnderHeader(listState).backdropSource(listSource),
                    contentPadding = PaddingValues(top = 4.dp, bottom = 124.dp),
                ) {
                    // Aviso del cerebro: el host no tiene una IA conectada todavía.
                    ui.brain?.takeIf { !it.configured }?.let { brain ->
                        item(key = "brain") {
                            Banner(
                                title = "Falta conectar la IA",
                                text = brain.reason?.takeIf { it.isNotBlank() }
                                    ?: "Lemo en $hostName no tiene una IA conectada. En tu PC: Ajustes → IA → Portátil.",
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

                    if (hasMain) {
                        item(key = MAIN_ID) {
                            val waiting = approvals.values.any { it.sessionId == MAIN_ID }
                            MainStage(
                                title = MAIN_TITLE,
                                time = main?.let { rowTime(it.updatedAt, System.currentTimeMillis()) }.orEmpty(),
                                says = rowStatus(main, waiting, MAIN_ID in ui.working, vm.draftOf(MAIN_ID)).first.ifEmpty { "Cuéntame, ¿en qué te ayudo?" },
                                waiting = waiting,
                                working = MAIN_ID in ui.working,
                                onClick = vm::openMain,
                                modifier = side,
                            )
                        }
                    }

                    val all = bots.orEmpty().map { it.bot }
                    bots?.let { list ->
                        item(key = "bots") { SectionTitle("Tu equipo") }
                        if (list.isEmpty()) item(key = "sin-bots") { FirstBot(vm::newBot, side) }
                        else item(key = "equipo") {
                            LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                items(list, key = { it.bot.id }) { (bot, session) ->
                                    val waiting = approvals.values.any { it.sessionId == bot.id }
                                    val (status, color) = rowStatus(session, waiting, bot.id in ui.working, vm.draftOf(bot.id), about = bot.instructions)
                                    BotCard(
                                        name = bot.name,
                                        look = bot.look,
                                        status = status,
                                        statusColor = color,
                                        waiting = waiting,
                                        working = bot.id in ui.working,
                                        onClick = { vm.openChat(bot.id) },
                                        onEdit = { vm.editBot(bot) },
                                        onDelete = { botToDelete = bot },
                                        modifier = Modifier.animateItem(),
                                    )
                                }
                                item(key = "nuevo") { NewTile("Nuevo bot", 112.dp, 162.dp, vm::newBot) }
                            }
                        }
                    }

                    // Hacen falta dos bots para el primero.
                    groups?.takeIf { it.isNotEmpty() || all.size >= MIN_MEMBERS }?.let { list ->
                        item(key = "grupos") { SectionTitle("Grupos") }
                        item(key = "los-grupos") {
                            LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                items(list, key = { it.group.id }) { (group, session) ->
                                    val members = group.membersOf(all)
                                    val waiting = approvals.values.any { it.sessionId == group.id }
                                    val (status, color) = rowStatus(session, waiting, group.id in ui.working, vm.draftOf(group.id), about = joinNames(members))
                                    GroupCard(
                                        name = group.name,
                                        looks = members.map { it.look },
                                        status = status,
                                        statusColor = color,
                                        waiting = waiting,
                                        onClick = { vm.openChat(group.id) },
                                        onEdit = { vm.editGroup(group) },
                                        onDelete = { groupToDelete = group },
                                        modifier = Modifier.animateItem(),
                                    )
                                }
                                item(key = "nuevo") { NewTile("Nuevo grupo", 128.dp, 118.dp, vm::newGroup) }
                            }
                        }
                    }

                    if (shown.isNotEmpty()) {
                        if (ui.stale && (offline != Offline.NONE || ui.error != null)) {
                            item(key = "stale") {
                                OfflineNote(
                                    "Copia guardada en el móvil · puede no estar al día",
                                    modifier = Modifier.padding(start = 20.dp, top = 12.dp),
                                )
                            }
                        }
                    } else {
                        item(key = "empty") {
                            when {
                                ui.error != null -> ErrorState(ui.error.orEmpty(), onRetry = vm::refreshAll)
                                ui.loaded && !hasMain -> EmptyState(hostName)
                            }
                        }
                    }
                    val now = System.currentTimeMillis()
                    for ((group, sessions) in shown.groupBy { dateGroup(it.updatedAt, now) }) {
                        item(key = "grupo:$group", contentType = "grupo") {
                            SectionTitle(group)
                        }
                        items(sessions, key = { it.id }, contentType = { "conversacion" }) { session ->
                            SessionRow(
                                session = session,
                                time = rowTime(session.updatedAt, now),
                                waiting = approvals.values.any { it.sessionId == session.id },
                                working = session.id in ui.working,
                                draft = vm.draftOf(session.id),
                                onClick = { vm.openChat(session.id) },
                                onDelete = { toDelete = session },
                                look = botIn(session.id)?.let { lookIn(session.id, bots) },
                                modifier = side.animateItem(),
                            )
                        }
                    }
                    if (shown.isNotEmpty() && ui.pages.hasMore) {
                        item(key = "mas") { MoreButton(loading = ui.pages.loadingMore, onClick = vm::showMoreSessions) }
                    }
                }
            }
        }

        // De cristal líquido: dobla las conversaciones que pasan por debajo.
        if (!search.open) CompositionLocalProvider(LocalBackdrop provides behind + listSource) {
            Dock(
                onTasks = vm::openTasks,
                onNew = { vm.openChat(null) },
                onScreen = { vm.openRemoteScreen() },
                modifier = Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(horizontal = 16.dp, vertical = 12.dp),
            )
        }
    }

    toDelete?.let { session ->
        DeleteSessionDialog(session.title, onDelete = { vm.deleteSession(session.id) }, onDismiss = { toDelete = null })
    }

    fun delete(change: suspend () -> Unit) {
        scope.launch {
            try {
                change()
            } catch (e: LemoException) {
                vm.showMessage(e.message.orEmpty())
            }
        }
    }
    botToDelete?.let { bot -> DeleteBotDialog(bot.name, onDelete = { delete { vm.deleteBot(bot.id) } }, onDismiss = { botToDelete = null }) }
    groupToDelete?.let { group -> DeleteGroupDialog(group.name, onDelete = { delete { vm.deleteGroup(group.id) } }, onDismiss = { groupToDelete = null }) }

    alertsHelp?.let { help ->
        val battery = help == AlertsHelp.Battery
        AlertDialog(
            onDismissRequest = vm::closeAlertsHelp,
            title = { Text("Avisos con la app cerrada") },
            text = {
                Text(
                    if (battery) {
                        "Para que los avisos lleguen con Lemo cerrado, permite que Lemo funcione sin restricciones de batería. " +
                            "En Xiaomi, Redmi o POCO activa también «Inicio automático» para Lemo " +
                            "(Ajustes → Aplicaciones → Lemo)."
                    } else {
                        "Para que los avisos lleguen con Lemo cerrado, activa «Inicio automático» en los ajustes de la aplicación. " +
                            "Si ya lo tienes activado, no hace falta nada más."
                    },
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    vm.closeAlertsHelp()
                    if (battery) BackgroundAlerts.openBatterySettings(context) else BackgroundAlerts.openAppSettings(context)
                }) { Text("Abrir ajustes") }
            },
            dismissButton = { TextButton(onClick = vm::closeAlertsHelp) { Text("Ahora no") } },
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

/** Lo que sube por debajo de la cabecera se desvanece en vez de cortarse. */
private fun Modifier.fadeUnderHeader(list: LazyListState): Modifier = this
    .graphicsLayer { compositingStrategy = if (list.canScrollBackward) CompositingStrategy.Offscreen else CompositingStrategy.Auto }
    .drawWithContent {
        drawContent()
        if (list.canScrollBackward) {
            val height = 28.dp.toPx()
            drawRect(
                Brush.verticalGradient(listOf(Color.Transparent, Color.Black), endY = height),
                size = Size(size.width, height),
                blendMode = BlendMode.DstIn,
            )
        }
    }

/** Confirmar el borrado de una conversación (desde la lista o desde ella misma). */
@Composable
fun DeleteSessionDialog(title: String, onDelete: () -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("¿Borrar esta conversación?") },
        text = {
            Text(
                "«${title.ifBlank { "Conversación" }}» se borrará del portátil y de los dispositivos " +
                    "que la sincronizan. No se puede deshacer.",
            )
        },
        confirmButton = {
            TextButton(onClick = {
                onDismiss()
                onDelete()
            }) { Text("Borrar", color = MaterialTheme.colorScheme.error) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancelar") } },
    )
}

/** «● Conectado a antix» / «● Conectando…» / «● Reconectando en 5 s». */
@Composable
private fun LinkChip(link: LinkState, hostName: String) {
    val (dot, text) = when (link) {
        LinkState.Live -> Color(0xFF22B573) to "Conectado a $hostName"
        LinkState.Connecting -> MaterialTheme.colorScheme.outline to "Conectando con $hostName…"
        is LinkState.Retrying -> MaterialTheme.colorScheme.error to "Reconectando en ${link.seconds} s"
        LinkState.NoNetwork -> MaterialTheme.colorScheme.error to "Sin conexión a internet"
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
        modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 12.dp),
    ) { body() }
}

/** En qué va una conversación o cómo terminó, y su color. */
@Composable
private fun rowStatus(
    session: SessionSummary?,
    waiting: Boolean,
    working: Boolean,
    draft: String,
    /** Lo que se lee si está sin estrenar. */
    about: String = "",
): Pair<String, Color> {
    val colors = MaterialTheme.colorScheme
    val preview = remember(session?.preview) { session?.preview?.let { cleanSnippet(it, "") }.orEmpty() }
    return when {
        waiting -> "Espera tu respuesta" to colors.tertiary
        working -> "Trabajando…" to colors.primary
        draft.isNotEmpty() -> "Borrador: $draft" to colors.primary
        preview.isNotEmpty() -> preview to colors.onSurfaceVariant
        about.isNotEmpty() && session?.messageCount == 0 -> cleanSnippet(about, "") to colors.onSurfaceVariant
        // Un portátil anterior no manda el último mensaje.
        else -> session?.let { messageCount(it.messageCount) }.orEmpty() to colors.onSurfaceVariant
    }
}

@Composable
private fun SectionTitle(text: String) = Text(
    text,
    style = MaterialTheme.typography.titleLarge,
    modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 24.dp, bottom = 10.dp).semantics { heading() },
)

/** Una conversación suelta: título y hora, y debajo en qué va o cómo terminó. Mantenerla pulsada abre su menú. */
@Composable
private fun SessionRow(
    session: SessionSummary,
    time: String,
    waiting: Boolean,
    working: Boolean,
    draft: String,
    onClick: () -> Unit,
    onDelete: () -> Unit,
    modifier: Modifier = Modifier,
    /** La lleva un bot aparte: un encargo o una tarea suya. */
    look: Look? = null,
) {
    val scheme = MaterialTheme.colorScheme
    var menuOpen by remember { mutableStateOf(false) }
    val haptics = LocalHapticFeedback.current
    val (emoji, title) = remember(session.title) { splitEmoji(session.title.ifBlank { "Conversación" }) }
    Box(modifier.fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .clip(MaterialTheme.shapes.medium)
                .combinedClickable(
                    onClick = onClick,
                    onLongClick = {
                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                        menuOpen = true
                    },
                    onLongClickLabel = "Opciones",
                )
                .padding(horizontal = 4.dp, vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(44.dp).background(scheme.primaryContainer, RoundedCornerShape(16.dp)), contentAlignment = Alignment.Center) {
                when {
                    look != null -> LemoAvatar(38.dp, look = look, busy = working)
                    working -> CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.5.dp)
                    emoji != null -> Text(emoji, style = MaterialTheme.typography.titleMedium)
                    else -> Icon(LemoIcons.Chat, contentDescription = null, tint = scheme.onPrimaryContainer, modifier = Modifier.size(20.dp))
                }
            }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                    Spacer(Modifier.width(10.dp))
                    Text(time, style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant, maxLines = 1)
                }
                val (status, color) = rowStatus(session, waiting, working, draft)
                Text(status, style = MaterialTheme.typography.bodyMedium, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        LemoMenu(menuOpen, onDismiss = { menuOpen = false }) {
            MenuItem("Borrar conversación", Icons.Filled.Delete) { menuOpen = false; onDelete() }
        }
    }
}

/** «Ver más»: trae del portátil las veinte siguientes. */
@Composable
private fun MoreButton(loading: Boolean, onClick: () -> Unit) {
    Box(Modifier.fillMaxWidth().padding(top = 14.dp), contentAlignment = Alignment.Center) {
        GlassSurface(onClick = onClick, enabled = !loading, shape = RoundedCornerShape(50), liquid = false) {
            Row(
                Modifier.heightIn(min = 48.dp).padding(horizontal = 24.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (loading) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                Text(if (loading) "Cargando…" else "Ver más", style = MaterialTheme.typography.labelLarge)
            }
        }
    }
}

@Composable
private fun EmptyState(hostName: String) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 56.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        LemoAvatar(size = 128.dp, modifier = Modifier.bobbing())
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
internal fun relativeTime(millis: Long): String {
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
