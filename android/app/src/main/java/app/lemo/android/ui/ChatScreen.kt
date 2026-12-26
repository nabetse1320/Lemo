package app.lemo.android.ui

import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.material3.FloatingActionButtonDefaults
import app.lemo.android.ui.theme.glass
import app.lemo.android.ui.theme.LocalGlass
import app.lemo.android.ui.theme.accentFill
import app.lemo.android.ui.theme.GlassSurface
import app.lemo.android.ui.theme.BackdropSource
import app.lemo.android.ui.theme.LocalBackdrop
import app.lemo.android.ui.theme.backdropSource
import app.lemo.android.ui.theme.liquidActive
import app.lemo.android.ui.theme.liquidGroup
import app.lemo.android.ui.theme.liquidLook
import app.lemo.android.ui.theme.rememberLiquidGroup
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.filled.Close
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Call
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.KeyboardArrowDown
import app.lemo.android.protocol.MAIN_ID
import app.lemo.android.protocol.isThread
import app.lemo.android.protocol.joinNames
import app.lemo.android.protocol.membersOf
import app.lemo.android.protocol.errandsIn
import app.lemo.android.protocol.pendingFor
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch

private val SUGGESTIONS = listOf(
    "¿Qué hay abierto en la pantalla del portátil?",
    "¿Cuánto espacio libre le queda al disco?",
    "Resume lo que hablamos la última vez",
)

/** Conversación: cabecera, vista previa de la pantalla del host, historial, permisos y entrada. */
@Composable
fun ChatScreen(vm: AppViewModel) {
    val chat = shownChat(vm)
    val approvals by vm.approvals.collectAsStateWithLifecycle()
    val speak by vm.speakReplies.collectAsStateWithLifecycle()
    val config by vm.config.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()
    var followBottom by remember { mutableStateOf(true) }

    BackHandler(onBack = vm::leaveOpenChat)

    // Lo que se ve en la caja: su propio estado, no la copia que vuelve de «chat».
    val input = rememberSyncedText(vm.chat, { it.input }, vm::onInputChange)

    val sessionsUi by vm.sessions.collectAsStateWithLifecycle()
    var brainOpen by remember { mutableStateOf(false) }
    if (brainOpen) BrainDialog(vm, sessionsUi.brain) { brainOpen = false }
    var confirmDelete by remember { mutableStateOf(false) }
    val openId = chat.sessionId
    val bots by vm.bots.collectAsStateWithLifecycle()
    val bot = bots?.find { it.bot.id == openId }?.bot
    val groups by vm.groups.collectAsStateWithLifecycle()
    val group = groups?.find { it.group.id == openId }?.group
    val members = remember(group, bots) { group?.membersOf(bots.orEmpty().map { it.bot }).orEmpty() }
    if (confirmDelete && openId != null) {
        DeleteSessionDialog(chat.title, onDelete = { vm.deleteSession(openId) }, onDismiss = { confirmDelete = false })
    }
    // Adjuntar: cualquier archivo (fotos, videos, documentos…).
    val pickLauncher = rememberLauncherForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        vm.addAttachments(uris)
    }

    // Permiso de micrófono: se pide al dictar por primera vez.
    val micLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) vm.startDictation() else vm.showMessage("Necesito permiso del micrófono para dictar.")
    }
    val call by vm.call.collectAsStateWithLifecycle()
    val offline by vm.offline.collectAsStateWithLifecycle()
    val callMicLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) vm.startCall() else vm.showMessage("Necesito permiso del micrófono para la llamada.")
    }

    // Sigue al último mensaje mientras el usuario no suba a leer lo anterior.
    LaunchedEffect(listState) {
        snapshotFlow { listState.isScrollInProgress to !listState.canScrollForward }.collect { (scrolling, atEnd) ->
            if (atEnd) followBottom = true else if (scrolling) followBottom = false
        }
    }
    LaunchedEffect(chat.items) {
        if (chat.items.isNotEmpty() && followBottom) listState.scrollToItem(chat.items.lastIndex)
    }

    LoadOlderDays(listState, chat.older, vm::loadOlderDays)
    var dayToDelete by remember { mutableStateOf<String?>(null) }
    dayToDelete?.let { day -> DeleteDayDialog(day, onDelete = { vm.deleteDay(day) }, onDismiss = { dayToDelete = null }) }
    val hasMain by vm.hasMain.collectAsStateWithLifecycle()

    val hostName = config?.hostName?.takeIf { it.isNotBlank() } ?: "el portátil"
    val errands by vm.errands.collectAsStateWithLifecycle()
    val sessionApprovals = pendingFor(approvals.values, chat.sessionId, errands) { it.sessionId }
    val secureForms by vm.secureForms.collectAsStateWithLifecycle()
    val sessionForms = pendingFor(secureForms.values, chat.sessionId, errands) { it.sessionId }
    // Con un formulario seguro abierto, Android no deja capturar la pantalla de la app.
    val activity = androidx.compose.ui.platform.LocalContext.current as? android.app.Activity
    androidx.compose.runtime.DisposableEffect(activity, sessionForms.isNotEmpty()) {
        val secure = sessionForms.isNotEmpty()
        if (secure) activity?.window?.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
        onDispose {
            if (secure) activity?.window?.clearFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
        }
    }

    // El historial ocupa toda la pantalla y pasa por debajo de la cabecera y de la caja de escribir,
    // que son de cristal líquido: se graba (listSource) para que ellas lo vean y lo doblen.
    val density = LocalDensity.current
    var topInset by remember { mutableStateOf(0.dp) }
    var bottomInset by remember { mutableStateOf(0.dp) }
    val listSource = remember { BackdropSource() }
    val behind = LocalBackdrop.current
    LaunchedEffect(bottomInset) {
        if (followBottom && chat.items.isNotEmpty()) listState.scrollToItem(chat.items.lastIndex)
    }

    Box(modifier = Modifier.fillMaxSize()) {
        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize().backdropSource(listSource),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = topInset + 12.dp, bottom = bottomInset + 16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            itemsIndexed(chat.items, key = { _, item -> item.key }) { i, item ->
                ChatItemView(
                    item = item,
                    onDownload = vm::downloadFile,
                    onOpen = vm::openFile,
                    media = vm.media,
                    onDeleteDay = { dayToDelete = it },
                    onUndoMemories = vm::undoMemories,
                    onOpenChat = vm::openLinked,
                    who = chat.items.nameAt(i),
                    bots = bots,
                )
            }
        }
        // Encima de la lista (vacía), para que sus sugerencias reciban los toques.
        Box(modifier = Modifier.fillMaxSize().padding(top = topInset, bottom = bottomInset)) {
            when {
                chat.loading -> CircularProgressIndicator(modifier = Modifier.align(Alignment.Center))
                chat.loadingOlder -> CircularProgressIndicator(
                    modifier = Modifier.align(Alignment.TopCenter).padding(top = 10.dp).size(22.dp),
                    strokeWidth = 2.dp,
                )
                chat.items.isEmpty() -> EmptyChat(
                    looks = members.map { it.look },
                    title = group?.name ?: if (bot == null) "¿En qué te ayudo?" else "Soy ${bot.name}",
                    about = when {
                        group != null -> "Aquí hablas con ${joinNames(members)}. Escribe @ y un nombre para llamar a uno."
                        else -> bot?.instructions ?: "Trabajo desde $hostName: puedo usar sus archivos, sus comandos y su pantalla."
                    },
                    // Una sugerencia sustituiría lo escrito o lo compartido.
                    suggest = bot == null && group == null && chat.input.isBlank() && chat.attachments.isEmpty() && !chat.preparing,
                    onSuggestion = { text ->
                        vm.onInputChange(text)
                        vm.sendMessage()
                    },
                )
            }
        }

        CompositionLocalProvider(LocalBackdrop provides behind + listSource) {
        Column(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .fillMaxWidth()
                .onSizeChanged { topInset = with(density) { it.height.toDp() } },
        ) {
        ChatHeader(
            title = chat.title,
            looks = members.map { it.look },
            subtitle = when {
                chat.busy -> chat.speaker?.let { "Turno de ${it.name}" } ?: "Pensando…"
                group != null -> joinNames(members)
                bot?.model != null -> bot.model
                !sessionsUi.brain?.model.isNullOrBlank() -> sessionsUi.brain?.model.orEmpty()
                chat.subtitle.isNotBlank() -> chat.subtitle
                else -> "En $hostName"
            },
            busy = chat.busy,
            offline = offlineText(offline, chat.stale),
            speak = speak,
            inCall = call.active,
            onBack = vm::leaveOpenChat,
            backLabel = vm.backLabel(chat.trail.lastOrNull()),
            menu = { close ->
                if (hasMain && chat.sessionId != MAIN_ID) {
                    MenuItem("Ir a Lemo", Icons.Filled.Home) { close(); vm.openMain() }
                }
                if (chat.sessionId != null) {
                    MenuItem("Nueva conversación", Icons.Filled.Add) { close(); vm.openChat(null) }
                }
                MenuItem("Leer las respuestas", LemoIcons.VolumeUp, checked = speak) { vm.setSpeakReplies(!speak) }
                MenuItem("Pantalla del portátil", LemoIcons.Screen) { close(); vm.openRemoteScreen(chat.sessionId) }
                MenuItem("IA del portátil", Icons.Filled.Settings) { close(); brainOpen = true }
                if (bot != null) MenuItem("Editar bot", Icons.Filled.Edit) { close(); vm.editBot(bot) }
                if (group != null) MenuItem("Editar grupo", Icons.Filled.Edit) { close(); vm.editGroup(group) }
                // Las que no se acaban se borran por días.
                if (chat.sessionId != null && !isThread(chat.sessionId)) {
                    MenuItem("Borrar conversación", Icons.Filled.Delete) { close(); confirmDelete = true }
                }
            },
            onMuteReplies = { vm.setSpeakReplies(false) },
            onCall = {
                if (call.active) {
                    vm.hangUpCall()
                } else if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
                    PackageManager.PERMISSION_GRANTED
                ) {
                    vm.startCall()
                } else {
                    callMicLauncher.launch(Manifest.permission.RECORD_AUDIO)
                }
            },
        )

        chat.screen?.let { preview ->
            ScreenPreviewCard(
                preview = preview,
                onToggle = vm::toggleScreenExpanded,
                onClose = vm::dismissScreenPreview,
            )
        }

        }

            androidx.compose.animation.AnimatedVisibility(
                visible = !followBottom && chat.items.isNotEmpty(),
                enter = fadeIn() + scaleIn(),
                exit = fadeOut() + scaleOut(),
                modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = bottomInset + 10.dp),
            ) {
                SmallFloatingActionButton(
                    onClick = {
                        followBottom = true
                        scope.launch { listState.animateScrollToItem(chat.items.lastIndex) }
                    },
                    shape = CircleShape,
                    containerColor = Color.Transparent,
                    contentColor = MaterialTheme.colorScheme.onSurface,
                    elevation = FloatingActionButtonDefaults.elevation(0.dp, 0.dp, 0.dp, 0.dp),
                    modifier = Modifier.glass(CircleShape, strong = true),
                ) {
                    Icon(Icons.Filled.KeyboardArrowDown, contentDescription = "Ir al último mensaje")
                }
            }

        Column(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .onSizeChanged { bottomInset = with(density) { it.height.toDp() } }
                .imePadding()
                .navigationBarsPadding(),
        ) {
            val speaking by vm.speaking.collectAsStateWithLifecycle()
            if (call.active) {
                CallBar(call, onInterrupt = vm::interruptCall, onVoiceInterrupt = vm::setVoiceInterrupt, onHangUp = { vm.hangUpCall() })
            } else {
                SpeechBar(speaking, onSkip = vm::skipSpeech, onMute = vm::muteSpeech)
            }
            val status = chat.status ?: when {
                chat.preparing -> "Preparando los archivos…"
                chat.busy && sessionApprovals.none { it.second == null } && sessionForms.none { it.second == null } -> chat.speaker?.let { "Turno de ${it.name}" } ?: "Pensando…"
                else -> null
            }
            ErrandsBar(errandsIn(chat.sessionId, errands), onOpen = { vm.openLinked(it.chat) }, onStop = vm::stopErrand)
            sessionApprovals.forEach { (approval, errand) ->
                ApprovalCard(
                    approval = approval,
                    onAnswer = vm::respondApproval,
                    onOpenScreen = { vm.openRemoteScreen(approval.sessionId) },
                    errand = errand,
                )
            }

            sessionForms.forEach { (form, errand) ->
                SecureFormCard(form = form, onSubmit = { id, values -> vm.submitSecureForm(id, values) }, errand = errand)
            }

            if (chat.attachments.isNotEmpty()) {
                AttachmentTray(
                    attachments = chat.attachments,
                    // De un modelo propio no se sabe qué admite: decide el portátil.
                    supported = sessionsUi.brain?.attachments.takeIf { bot?.provider == null && group == null },
                    model = sessionsUi.brain?.model.orEmpty(),
                    onRemove = vm::removeAttachment,
                )
            }

            MentionBar(input, remember(bots) { bots.orEmpty().map { it.bot } }, group, openId)
            // Quien trabaja se asoma por detrás de la caja de escribir.
            WhoWorks(
                status,
                look = chat.speaker?.let { who -> members.find { it.id == who.id } }?.look ?: LocalLook.current,
                talking = chat.status == null && (chat.items.lastOrNull() as? ChatItem.Lemo)?.let { it.streaming && it.text.isNotEmpty() } == true,
            )
            Composer(
                input = input,
                placeholder = writeTo(bot, group),
                hasAttachments = chat.attachments.isNotEmpty(),
                onAttach = { pickLauncher.launch("*/*") },
                busy = chat.busy,
                sending = chat.sending,
                preparing = chat.preparing,
                listening = chat.listening,
                onSend = vm::sendMessage,
                onStop = vm::stopGeneration,
                onMic = {
                    if (chat.listening) {
                        vm.stopDictation()
                    } else if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
                        PackageManager.PERMISSION_GRANTED
                    ) {
                        vm.startDictation()
                    } else {
                        micLauncher.launch(Manifest.permission.RECORD_AUDIO)
                    }
                },
            )
        }
        }
    }
}

@Composable
private fun ChatHeader(
    title: String,
    /** Los de un grupo. Si no lo es, sale con quien se habla (LocalLook). */
    looks: List<Look>,
    subtitle: String,
    busy: Boolean,
    offline: String?,
    speak: Boolean,
    inCall: Boolean,
    onBack: () -> Unit,
    backLabel: String,
    onMuteReplies: () -> Unit,
    onCall: () -> Unit,
    /** Opciones de «⋮»; recibe cómo cerrarlo. */
    menu: @Composable (close: () -> Unit) -> Unit,
) {
    var menuOpen by remember { mutableStateOf(false) }
    // Barra de cristal con las esquinas de abajo redondeadas: los mensajes pasan por debajo.
    GlassSurface(
        shape = RoundedCornerShape(bottomStart = 30.dp, bottomEnd = 30.dp),
        strong = true,
        elevation = 8.dp,
        contentColor = MaterialTheme.colorScheme.onSurface,
        bottomEdgeOnly = true,
    ) {
        Column(Modifier.statusBarsPadding()) {
            Row(
                modifier = Modifier.fillMaxWidth().heightIn(min = 66.dp).padding(horizontal = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = backLabel)
                }
                if (looks.isEmpty()) LemoAvatar(size = 46.dp, busy = busy) else Faces(looks.take(4), 34.dp)
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    Text(title, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(
                        subtitle,
                        style = MaterialTheme.typography.labelMedium,
                        color = if (busy) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                // Solo mientras está encendida: así se sabe que Lemo va a hablar y se apaga de un toque.
                if (speak) {
                    IconButton(onClick = onMuteReplies) {
                        Icon(LemoIcons.VolumeUp, contentDescription = "Dejar de leer las respuestas", tint = MaterialTheme.colorScheme.primary)
                    }
                }
                IconButton(onClick = onCall) {
                    Icon(
                        Icons.Filled.Call,
                        contentDescription = if (inCall) "Colgar la llamada" else "Llamar a Lemo",
                        tint = if (inCall) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Box {
                    IconButton(onClick = { menuOpen = true }) {
                        Icon(Icons.Filled.MoreVert, contentDescription = "Más opciones")
                    }
                    LemoMenu(menuOpen, onDismiss = { menuOpen = false }) { menu { menuOpen = false } }
                }
            }
            // Debajo y a todo lo ancho: junto al título no cabe.
            if (offline != null) OfflineNote(offline, modifier = Modifier.padding(start = 20.dp, end = 16.dp, bottom = 8.dp))
        }
    }
}

@Composable
private fun EmptyChat(looks: List<Look>, title: String, about: String, suggest: Boolean, onSuggestion: (String) -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().padding(horizontal = 28.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        if (looks.isEmpty()) LemoAvatar(size = 156.dp, modifier = Modifier.bobbing(7.dp)) else Faces(looks.take(5), 88.dp, Modifier.bobbing())
        Spacer(Modifier.size(18.dp))
        Text(title, style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
        Spacer(Modifier.size(6.dp))
        Text(
            about,
            style = MaterialTheme.typography.bodyMedium,
            maxLines = 8,
            overflow = TextOverflow.Ellipsis,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.size(20.dp))
        for (text in if (suggest) SUGGESTIONS else emptyList()) {
            GlassSurface(
                onClick = { onSuggestion(text) },
                shape = MaterialTheme.shapes.medium,
                modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
            ) {
                Text(text, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp))
            }
        }
    }
}

/** Caja de escritura en forma de píldora, con dictado dentro y botón de enviar/detener al lado. */
@Composable
private fun Composer(
    input: SyncedText,
    placeholder: String,
    hasAttachments: Boolean,
    onAttach: () -> Unit,
    busy: Boolean,
    sending: Boolean,
    preparing: Boolean,
    listening: Boolean,
    onSend: () -> Unit,
    onStop: () -> Unit,
    onMic: () -> Unit,
) {
    // Con cristal líquido, la caja y el botón son una sola gota: dos formas que se funden por un
    // cuello de cristal (liquidGroup). Sin él, una píldora de cristal y un botón al lado.
    val liquid = liquidActive()
    val group = rememberLiquidGroup()
    val pill = RoundedCornerShape(28.dp)
    val listenTint = if (listening) MaterialTheme.colorScheme.error.copy(alpha = 0.45f) else null
    val look = liquidLook(strong = true, tint = listenTint)
    val neck = with(LocalDensity.current) { 22.dp.toPx() }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .then(if (liquid) Modifier.liquidGroup(group, look, neck) else Modifier)
            .padding(start = 12.dp, end = 12.dp, top = 6.dp, bottom = 10.dp),
        verticalAlignment = Alignment.Bottom,
    ) {
        val field: @Composable () -> Unit = {
            Row(verticalAlignment = Alignment.Bottom) {
                TextField(
                    value = input.value,
                    onValueChange = input.onValueChange,
                    placeholder = { Text(if (listening) "Te escucho…" else placeholder) },
                    maxLines = 6,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                    colors = TextFieldDefaults.colors(
                        focusedContainerColor = Color.Transparent,
                        unfocusedContainerColor = Color.Transparent,
                        disabledContainerColor = Color.Transparent,
                        focusedIndicatorColor = Color.Transparent,
                        unfocusedIndicatorColor = Color.Transparent,
                        disabledIndicatorColor = Color.Transparent,
                    ),
                    textStyle = MaterialTheme.typography.bodyLarge,
                    modifier = Modifier.weight(1f),
                )
                IconButton(onClick = onAttach, enabled = !sending, modifier = Modifier.padding(bottom = 4.dp)) {
                    Icon(
                        imageVector = LemoIcons.Attach,
                        contentDescription = "Adjuntar archivos",
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                IconButton(onClick = onMic, modifier = Modifier.padding(end = 4.dp, bottom = 4.dp)) {
                    Icon(
                        imageVector = LemoIcons.Mic,
                        contentDescription = if (listening) "Parar el dictado" else "Dictar",
                        tint = if (listening) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        if (liquid) {
            Surface(
                shape = pill,
                color = Color.Transparent,
                contentColor = MaterialTheme.colorScheme.onSurface,
                modifier = with(group) { Modifier.weight(1f).part(0, pill) },
                content = field,
            )
        } else {
            GlassSurface(shape = pill, strong = true, elevation = 6.dp, tint = listenTint, modifier = Modifier.weight(1f), content = field)
        }
        Spacer(Modifier.width(if (liquid) 6.dp else 8.dp))
        // En la gota, el botón va dentro de un círculo de cristal un poco mayor.
        val slot = if (liquid) with(group) { Modifier.size(58.dp).part(1, CircleShape).padding(6.dp) } else Modifier.size(52.dp)
        // Con Lemo trabajando: si hay algo escrito, Enviar (va en cola); si no, Detener.
        if (busy && input.text.isBlank() && !hasAttachments && !sending) {
            FilledIconButton(
                onClick = onStop,
                modifier = slot,
                colors = IconButtonDefaults.filledIconButtonColors(
                    containerColor = MaterialTheme.colorScheme.errorContainer,
                    contentColor = MaterialTheme.colorScheme.onErrorContainer,
                ),
            ) {
                Icon(LemoIcons.Stop, contentDescription = "Detener")
            }
        } else {
            val canSend = (input.text.isNotBlank() || hasAttachments) && !sending && !preparing
            FilledIconButton(
                onClick = onSend,
                enabled = canSend,
                modifier = if (liquid && !(canSend || sending)) slot else slot.accentFill(CircleShape, enabled = canSend || sending),
                colors = IconButtonDefaults.filledIconButtonColors(
                    containerColor = Color.Transparent,
                    contentColor = LocalGlass.current.onAccent,
                    disabledContainerColor = Color.Transparent,
                    disabledContentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                ),
            ) {
                if (sending) {
                    CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = LocalGlass.current.onAccent)
                } else {
                    Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Enviar")
                }
            }
        }
    }
}

/** Archivos elegidos para el próximo mensaje, con su aviso si el modelo del portátil no los admite. */
@Composable
private fun AttachmentTray(
    attachments: List<Attachment>,
    supported: List<String>?,
    model: String,
    onRemove: (Long) -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(max = 220.dp)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 14.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        attachments.forEach { file ->
            val warning = attachmentWarning(file, supported, model)
            GlassSurface(shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth()) {
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(start = 12.dp, top = 6.dp, bottom = 6.dp)) {
                    Text(attachmentEmoji(file.kind), style = MaterialTheme.typography.titleMedium)
                    Spacer(Modifier.width(10.dp))
                    Column(Modifier.weight(1f)) {
                        Text(
                            file.name,
                            style = MaterialTheme.typography.bodyMedium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            formatSize(file.size),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        if (warning != null) {
                            Text(warning, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.error)
                        }
                    }
                    IconButton(onClick = { onRemove(file.key) }) {
                        Icon(Icons.Filled.Close, contentDescription = "Quitar ${file.name}")
                    }
                }
            }
        }
    }
}
