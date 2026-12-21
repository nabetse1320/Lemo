package app.lemo.android.ui

import androidx.compose.material3.FloatingActionButtonDefaults
import app.lemo.android.ui.theme.glass
import app.lemo.android.ui.theme.accentFill
import app.lemo.android.ui.theme.GlassSurface
import app.lemo.android.ui.theme.LocalGlass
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
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.filled.Close
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.foundation.lazy.items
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
    val chat by vm.chat.collectAsStateWithLifecycle()
    val approvals by vm.approvals.collectAsStateWithLifecycle()
    val speak by vm.speakReplies.collectAsStateWithLifecycle()
    val config by vm.config.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()
    var followBottom by remember { mutableStateOf(true) }

    BackHandler(onBack = vm::backToSessions)

    val sessionsUi by vm.sessions.collectAsStateWithLifecycle()
    var brainOpen by remember { mutableStateOf(false) }
    if (brainOpen) BrainDialog(vm, sessionsUi.brain) { brainOpen = false }
    // Adjuntar: cualquier archivo (fotos, videos, documentos…).
    val pickLauncher = rememberLauncherForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        vm.addAttachments(uris)
    }

    // Permiso de micrófono: se pide al dictar por primera vez.
    val micLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) vm.startDictation() else vm.showMessage("Necesito permiso del micrófono para dictar.")
    }
    val call by vm.call.collectAsStateWithLifecycle()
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

    val hostName = config?.hostName?.takeIf { it.isNotBlank() } ?: "el portátil"
    val sessionApprovals = chat.sessionId?.let { id -> approvals.values.filter { it.sessionId == id } }.orEmpty()
    val secureForms by vm.secureForms.collectAsStateWithLifecycle()
    val sessionForms = chat.sessionId?.let { id -> secureForms.values.filter { it.sessionId == id } }.orEmpty()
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
            items(chat.items, key = { it.key }) { item ->
                ChatItemView(
                    item = item,
                    onDownload = vm::downloadFile,
                    onOpen = vm::openFile,
                )
            }
        }
        // Encima de la lista (vacía), para que sus sugerencias reciban los toques.
        Box(modifier = Modifier.fillMaxSize().padding(top = topInset, bottom = bottomInset)) {
            when {
                chat.loading -> CircularProgressIndicator(modifier = Modifier.align(Alignment.Center))
                chat.items.isEmpty() -> EmptyChat(
                    hostName = hostName,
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
            subtitle = when {
                chat.busy -> "Pensando…"
                sessionsUi.brain?.model?.isNotBlank() == true -> sessionsUi.brain!!.let { it.provider + " · " + it.model }
                chat.subtitle.isNotBlank() -> chat.subtitle
                else -> "En $hostName"
            },
            busy = chat.busy,
            speak = speak,
            inCall = call.active,
            onBack = vm::backToSessions,
            onBrain = { brainOpen = true },
            onToggleSpeak = { vm.setSpeakReplies(!speak) },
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
                CallBar(call, onInterrupt = vm::interruptCall, onHangUp = { vm.hangUpCall() })
            } else {
                SpeechBar(speaking, onSkip = vm::skipSpeech, onMute = vm::muteSpeech)
            }
            val status = chat.status ?: if (chat.busy && sessionApprovals.isEmpty() && sessionForms.isEmpty()) "Lemo está pensando…" else null
            if (status != null) StatusLine(status)

            sessionApprovals.forEach { approval ->
                ApprovalCard(
                    approval = approval,
                    onAnswer = vm::respondApproval,
                    onOpenScreen = { vm.openRemoteScreen(approval.sessionId) },
                )
            }

            sessionForms.forEach { form ->
                SecureFormCard(form = form, onSubmit = { id, values -> vm.submitSecureForm(id, values) })
            }

            if (chat.attachments.isNotEmpty()) {
                AttachmentTray(
                    attachments = chat.attachments,
                    supported = sessionsUi.brain?.attachments,
                    model = sessionsUi.brain?.model.orEmpty(),
                    onRemove = vm::removeAttachment,
                )
            }

            Composer(
                input = chat.input,
                hasAttachments = chat.attachments.isNotEmpty(),
                onAttach = { pickLauncher.launch("*/*") },
                busy = chat.busy,
                sending = chat.sending,
                listening = chat.listening,
                onInputChange = vm::onInputChange,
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
    subtitle: String,
    busy: Boolean,
    speak: Boolean,
    inCall: Boolean,
    onBack: () -> Unit,
    onBrain: () -> Unit,
    onToggleSpeak: () -> Unit,
    onCall: () -> Unit,
) {
    // Barra de cristal con las esquinas de abajo redondeadas: los mensajes pasan por debajo.
    GlassSurface(
        shape = RoundedCornerShape(bottomStart = 26.dp, bottomEnd = 26.dp),
        strong = true,
        elevation = 8.dp,
        contentColor = MaterialTheme.colorScheme.onSurface,
        bottomEdgeOnly = true,
    ) {
        Column(Modifier.statusBarsPadding()) {
            Row(
                modifier = Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(horizontal = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Volver a las conversaciones")
                }
                LemoAvatar(size = 36.dp, busy = busy)
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    Text(
                        title,
                        style = MaterialTheme.typography.titleMedium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        subtitle,
                        style = MaterialTheme.typography.labelMedium,
                        color = if (busy) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                IconButton(onClick = onCall) {
                    Icon(
                        Icons.Filled.Call,
                        contentDescription = if (inCall) "Colgar la llamada" else "Llamar a Lemo",
                        tint = if (inCall) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                IconButton(onClick = onBrain) {
                    Icon(Icons.Filled.Settings, contentDescription = "IA del portátil")
                }
                IconButton(onClick = onToggleSpeak) {
                    Icon(
                        imageVector = if (speak) LemoIcons.VolumeUp else LemoIcons.VolumeOff,
                        contentDescription = if (speak) "Dejar de leer las respuestas" else "Leer respuestas en voz alta",
                        tint = if (speak) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun EmptyChat(hostName: String, onSuggestion: (String) -> Unit) {
    Column(
        modifier = Modifier.fillMaxSize().padding(horizontal = 28.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        LemoAvatar(size = 88.dp)
        Spacer(Modifier.size(16.dp))
        Text("¿En qué te ayudo?", style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
        Spacer(Modifier.size(6.dp))
        Text(
            "Trabajo desde $hostName: puedo usar sus archivos, sus comandos y su pantalla.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.size(20.dp))
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            SUGGESTIONS.forEach { text ->
                GlassSurface(
                    onClick = { onSuggestion(text) },
                    shape = RoundedCornerShape(14.dp),
                ) {
                    Text(
                        text,
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                    )
                }
            }
        }
    }
}

/** Caja de escritura en forma de píldora, con dictado dentro y botón de enviar/detener al lado. */
@Composable
private fun Composer(
    input: String,
    hasAttachments: Boolean,
    onAttach: () -> Unit,
    busy: Boolean,
    sending: Boolean,
    listening: Boolean,
    onInputChange: (String) -> Unit,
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
                    value = input,
                    onValueChange = onInputChange,
                    placeholder = { Text(if (listening) "Te escucho…" else "Pídele algo a Lemo…") },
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
        if (busy && input.isBlank() && !hasAttachments && !sending) {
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
            val canSend = (input.isNotBlank() || hasAttachments) && !sending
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
