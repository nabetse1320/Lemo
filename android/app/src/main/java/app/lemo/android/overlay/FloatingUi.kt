package app.lemo.android.overlay

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material3.AssistChip
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Call
import android.Manifest
import android.content.pm.PackageManager
import android.widget.Toast
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import app.lemo.android.ui.CallBar
import app.lemo.android.ui.OfflineNote
import app.lemo.android.ui.offlineText
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.draw.clip
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.lemo.android.phone.PhoneMode
import app.lemo.android.ui.AppViewModel
import app.lemo.android.ui.ApprovalCard
import app.lemo.android.ui.SecureFormCard
import app.lemo.android.ui.SpeechBar
import app.lemo.android.ui.ChatItem
import app.lemo.android.ui.ChatItemView
import app.lemo.android.ui.ChatMedia
import app.lemo.android.protocol.MAIN_ID
import app.lemo.android.protocol.MAIN_TITLE
import app.lemo.android.protocol.isThread
import app.lemo.android.protocol.joinNames
import app.lemo.android.protocol.membersOf
import app.lemo.android.ui.Faces
import app.lemo.android.ui.LocalLook
import app.lemo.android.ui.look
import app.lemo.android.ui.lookIn
import app.lemo.android.ui.theme.LookTheme
import app.lemo.android.ui.MentionBar
import app.lemo.android.ui.nameAt
import app.lemo.android.ui.writeTo
import app.lemo.android.protocol.errandsIn
import app.lemo.android.protocol.pendingFor
import app.lemo.android.ui.ErrandsBar
import app.lemo.android.protocol.SharedFile
import app.lemo.android.ui.LemoAvatar
import app.lemo.android.ui.LemoIcons
import app.lemo.android.ui.LoadOlderDays
import app.lemo.android.ui.WhoWorks
import app.lemo.android.ui.rememberControlSwitch
import app.lemo.android.ui.rememberSyncedText
import kotlinx.coroutines.delay

/** Contenido de la ventana flotante: burbuja o chat compacto, con la misma conversación que la app. */
@Composable
fun FloatingLemo(vm: AppViewModel, window: OverlayWindow, actions: FloatingActions) {
    val chat by vm.chat.collectAsStateWithLifecycle()
    val bots by vm.bots.collectAsStateWithLifecycle()
    // La burbuja y el chat, con la cara y el color de con quién se habla.
    LookTheme(lookIn(chat.sessionId, bots)) { FloatingContent(vm, window, actions) }
}

@Composable
private fun FloatingContent(vm: AppViewModel, window: OverlayWindow, actions: FloatingActions) {
    val chat by vm.chat.collectAsStateWithLifecycle()
    val approvals by vm.approvals.collectAsStateWithLifecycle()
    val phone by PhoneMode.state.collectAsStateWithLifecycle()
    val errands by vm.errands.collectAsStateWithLifecycle()
    val pending = pendingFor(approvals.values, chat.sessionId, errands) { it.sessionId }
    val secureForms by vm.secureForms.collectAsStateWithLifecycle()
    val forms = pendingFor(secureForms.values, chat.sessionId, errands) { it.sessionId }
    // Último mensaje de Lemo ya leído en el chat (para la vista previa junto a la burbuja).
    var seenKey by remember { mutableStateOf<Long?>(null) }
    val lastLemo = chat.items.lastOrNull { it is ChatItem.Lemo } as? ChatItem.Lemo
    val call by vm.call.collectAsStateWithLifecycle()

    val context = LocalContext.current
    val control = rememberControlSwitch(actions::openAccessibility) { Toast.makeText(context, it, Toast.LENGTH_LONG).show() }
    val toggles = PhoneToggles(phone.see, actions::setSee, control.checked, control.set)

    // Un permiso que espera respuesta abre el chat para que se vea.
    LaunchedEffect(pending.size, forms.size) {
        if (pending.isNotEmpty() || forms.isNotEmpty()) window.expand()
    }
    // Con un formulario seguro abierto, Android no deja capturar la ventana flotante.
    LaunchedEffect(forms.isNotEmpty()) { window.setSecure(forms.isNotEmpty()) }
    LaunchedEffect(window.expanded, lastLemo?.key) {
        if (window.expanded) seenKey = lastLemo?.key
    }
    // Al abrir el chat flotante, el aviso de esa conversación ya sobra.
    LaunchedEffect(window.expanded, chat.sessionId) {
        if (window.expanded) vm.onChatShown(floating = true)
    }

    if (window.expanded) {
        FloatingPanel(vm, window, actions, toggles, phone.workingSession != null, phone.workingLabel)
    } else {
        val preview = lastLemo?.takeIf { !it.streaming && it.key != seenKey && it.key != chat.openedWith && it.text.isNotBlank() }
            ?.let { reply -> reply.notice?.let { "${it.kind.icon} ${it.name}: ${it.text}" } ?: reply.who?.let { "${it.name}: ${reply.text}" } ?: reply.text }
        FloatingBubble(
            busy = chat.busy || phone.workingSession != null,
            working = phone.workingSession != null,
            workingLabel = phone.workingLabel,
            preview = preview,
            hasApproval = pending.isNotEmpty() || forms.isNotEmpty(),
            callStatus = if (call.active) call.status else null,
            onHangUp = { vm.hangUpCall() },
            toggles = toggles,
            window = window,
            onOpen = {
                vm.ensureFloatingChat()
                window.expand()
            },
            onStop = actions::stopWork,
        )
    }
}

private const val REST_AFTER_MS = 6_000L
private const val REST_OPACITY = 0.45f

@Composable
private fun FloatingBubble(
    busy: Boolean,
    working: Boolean,
    workingLabel: String,
    preview: String?,
    hasApproval: Boolean,
    /** Llamada en curso (null = ninguna): la burbuja muestra su estado y «Colgar». */
    callStatus: String?,
    onHangUp: () -> Unit,
    toggles: PhoneToggles,
    window: OverlayWindow,
    onOpen: () -> Unit,
    onStop: () -> Unit,
) {
    val size by BubbleSize.dp.collectAsStateWithLifecycle()
    // Sin usarla un rato se vuelve semitransparente, para tapar menos lo que hay detrás. Con Lemo
    // ocupado, una llamada o algo que responder sigue entera; un mensaje nuevo la despierta.
    val inUse = window.touched || window.menuOpen || busy || hasApproval || callStatus != null
    var resting by remember { mutableStateOf(false) }
    LaunchedEffect(inUse, preview, size) {
        resting = false
        if (!inUse) {
            delay(REST_AFTER_MS)
            resting = true
        }
    }
    val opacity by animateFloatAsState(if (resting) REST_OPACITY else 1f, tween(if (resting) 700 else 120), label = "reposo")
    val bubble = @Composable {
        BubbleOrb(
            size = size.dp,
            busy = busy,
            working = working,
            description = "Abrir el chat de Lemo",
            modifier = Modifier
                .pointerInput(Unit) {
                    detectDragGestures(
                        onDragStart = { window.closeMenu() },
                        onDragEnd = { window.snapBubble() },
                        onDrag = { change, drag ->
                            change.consume()
                            window.moveBy(drag.x, drag.y)
                        },
                    )
                }
                .combinedClickable(
                    onClickLabel = "Abrir el chat",
                    onLongClickLabel = "Ver la pantalla y controlar el teléfono",
                    onLongClick = window::openMenu,
                    onClick = { if (window.menuOpen) window.closeMenu() else onOpen() },
                ),
        ) {
            if (hasApproval) {
                Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .size(14.dp)
                        .background(MaterialTheme.colorScheme.error, CircleShape),
                )
            }
        }
    }
    val beside = @Composable {
        if (working) {
            // Botón visible para detener mientras Lemo usa el teléfono.
            Surface(
                onClick = onStop,
                shape = RoundedCornerShape(50),
                color = MaterialTheme.colorScheme.errorContainer,
                contentColor = MaterialTheme.colorScheme.onErrorContainer,
                shadowElevation = 6.dp,
            ) {
                Row(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(LemoIcons.Stop, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Column {
                        Text("Detener", style = MaterialTheme.typography.labelLarge)
                        if (workingLabel.isNotBlank()) {
                            Text(workingLabel, style = MaterialTheme.typography.labelSmall, maxLines = 1)
                        }
                    }
                }
            }
        } else if (callStatus != null) {
            Surface(
                onClick = onHangUp,
                shape = RoundedCornerShape(50),
                color = MaterialTheme.colorScheme.errorContainer,
                contentColor = MaterialTheme.colorScheme.onErrorContainer,
                shadowElevation = 6.dp,
            ) {
                Column(Modifier.padding(horizontal = 12.dp, vertical = 6.dp)) {
                    Text("Colgar", style = MaterialTheme.typography.labelLarge)
                    Text(callStatus, style = MaterialTheme.typography.labelSmall, maxLines = 1)
                }
            }
        } else if (preview != null && !window.menuOpen) {
            Surface(
                onClick = onOpen,
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.surface,
                shadowElevation = 6.dp,
                modifier = Modifier.widthIn(max = 220.dp),
            ) {
                Text(
                    preview,
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                )
            }
        }
    }
    val hasBeside = working || callStatus != null || preview != null || window.menuOpen
    // Con los interruptores abiertos, la burbuja se queda donde estaba y ellos salen a su altura.
    Row(
        verticalAlignment = if (window.menuOpen) Alignment.Top else Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        modifier = Modifier.graphicsLayer { alpha = opacity }.padding(BUBBLE_MARGIN_DP.dp),
    ) {
        if (!window.onRight) bubble()
        if (hasBeside) {
            Column(
                verticalArrangement = Arrangement.spacedBy(6.dp),
                horizontalAlignment = if (window.onRight) Alignment.End else Alignment.Start,
            ) {
                beside()
                if (window.menuOpen) PhoneMenu(toggles)
            }
        }
        if (window.onRight) bubble()
    }
}

@Composable
private fun FloatingPanel(
    vm: AppViewModel,
    window: OverlayWindow,
    actions: FloatingActions,
    toggles: PhoneToggles,
    working: Boolean,
    workingLabel: String,
) {
    val chat by vm.chat.collectAsStateWithLifecycle()
    val approvals by vm.approvals.collectAsStateWithLifecycle()
    val errands by vm.errands.collectAsStateWithLifecycle()
    val pending = pendingFor(approvals.values, chat.sessionId, errands) { it.sessionId }
    val secureForms by vm.secureForms.collectAsStateWithLifecycle()
    val forms = pendingFor(secureForms.values, chat.sessionId, errands) { it.sessionId }
    val listState = rememberLazyListState()
    val input = rememberSyncedText(vm.chat, { it.input }, vm::onInputChange)
    val offline by vm.offline.collectAsStateWithLifecycle()
    val hasMain by vm.hasMain.collectAsStateWithLifecycle()
    val bots by vm.bots.collectAsStateWithLifecycle()
    val bot = bots?.find { it.bot.id == chat.sessionId }?.bot
    val groups by vm.groups.collectAsStateWithLifecycle()
    val group = groups?.find { it.group.id == chat.sessionId }?.group
    val all = bots.orEmpty().map { it.bot }
    val members = group?.membersOf(all).orEmpty()
    // Con quién más se puede hablar: id, nombre y caras.
    val others = (all.map { Triple(it.id, it.name, listOf(it.look)) } + groups.orEmpty().map { (g) -> Triple(g.id, g.name, g.membersOf(all).map { it.look }) })
        .filter { it.first != chat.sessionId }
    var choosing by remember { mutableStateOf(false) }
    // A las que no se acaban se vuelve de un toque: siguen trabajando solas.
    val canLeave = !chat.busy || chat.trail.isNotEmpty() || isThread(chat.sessionId)
    // Al cargar días anteriores no cambia el último: se sigue donde se estaba leyendo.
    LaunchedEffect(chat.items.lastOrNull()) {
        if (chat.items.isNotEmpty()) listState.scrollToItem(chat.items.lastIndex)
    }
    LoadOlderDays(listState, chat.older, vm::loadOlderDays)
    // La ventana flotante no puede abrir pantallas encima: la imagen o el vídeo se ven en la app.
    val media = remember(vm, actions) {
        object : ChatMedia by vm.media {
            override fun open(file: SharedFile) {
                vm.media.open(file)
                actions.openApp()
            }
        }
    }

    Surface(
        shape = RoundedCornerShape(24.dp),
        color = MaterialTheme.colorScheme.surface,
        contentColor = MaterialTheme.colorScheme.onSurface,
        shadowElevation = 12.dp,
        modifier = Modifier.fillMaxSize(),
    ) {
        Column(Modifier.fillMaxSize()) {
            // Cabecera: se arrastra desde aquí.
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.primaryContainer)
                    .pointerInput(Unit) {
                        detectDragGestures { change, drag ->
                            change.consume()
                            window.moveBy(drag.x, drag.y)
                        }
                    }
                    .padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
            ) {
                if (group == null) LemoAvatar(size = 38.dp, busy = chat.busy) else Faces(members.take(3).map { it.look }, 28.dp)
                Spacer(Modifier.width(8.dp))
                // Con bots, tocar el nombre enseña con quién más se puede hablar.
                Column(
                    if (others.isEmpty()) Modifier.weight(1f)
                    else Modifier.weight(1f).clip(RoundedCornerShape(10.dp)).clickable(onClickLabel = "Cambiar de conversación") { choosing = !choosing },
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(chat.title, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                        if (others.isNotEmpty()) Icon(Icons.Filled.ArrowDropDown, contentDescription = null, modifier = Modifier.size(18.dp))
                    }
                    Text(
                        when {
                            chat.busy -> chat.speaker?.let { "Turno de ${it.name}" } ?: "Pensando…"
                            group != null -> joinNames(members)
                            else -> "Lemo flotante"
                        },
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                val context = LocalContext.current
                val call by vm.call.collectAsStateWithLifecycle()
                IconButton(onClick = {
                    when {
                        call.active -> vm.hangUpCall()
                        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
                            PackageManager.PERMISSION_GRANTED -> vm.startCall()
                        // Desde la ventana flotante no se puede pedir el permiso: se pide en la app.
                        else -> {
                            vm.showMessage("Abre Lemo y permite el micrófono (toca el teléfono del chat) para llamar.")
                            actions.openApp()
                        }
                    }
                }) {
                    Icon(
                        Icons.Filled.Call,
                        contentDescription = if (call.active) "Colgar la llamada" else "Llamar a Lemo",
                        tint = if (call.active) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (hasMain && chat.sessionId != MAIN_ID) {
                    // Desde un encargo de un bot se vuelve al bot.
                    val back = chat.trail.lastOrNull() ?: MAIN_ID
                    IconButton(onClick = { if (back == MAIN_ID) vm.openMain() else vm.leaveOpenChat() }, enabled = canLeave) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = vm.backLabel(back))
                    }
                } else {
                    IconButton(onClick = { vm.openChat(null) }, enabled = !chat.busy) {
                        Icon(Icons.Filled.Add, contentDescription = "Nueva conversación")
                    }
                }
                IconButton(onClick = actions::openApp) {
                    Icon(Icons.Filled.Home, contentDescription = "Abrir la app")
                }
                IconButton(onClick = window::collapse) {
                    Icon(Icons.Filled.KeyboardArrowDown, contentDescription = "Minimizar")
                }
                IconButton(onClick = actions::close) {
                    Icon(Icons.Filled.Close, contentDescription = "Cerrar Lemo flotante")
                }
            }

            // En línea y no en un menú: desde una ventana flotante no se pueden abrir otras.
            if (choosing && others.isNotEmpty()) {
                LazyRow(contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (hasMain && chat.sessionId != MAIN_ID) {
                        item(key = MAIN_ID) { AssistChip(onClick = { choosing = false; vm.openMain() }, enabled = canLeave, label = { Text(MAIN_TITLE) }) }
                    }
                    items(others, key = { it.first }) { (id, name, looks) ->
                        AssistChip(
                            onClick = { choosing = false; vm.openChat(id) },
                            enabled = canLeave,
                            label = { Text(name) },
                            leadingIcon = { Faces(looks, 24.dp) },
                        )
                    }
                }
            }

            PhoneChips(toggles, Modifier.padding(horizontal = 12.dp))

            offlineText(offline, chat.stale)?.let {
                OfflineNote(it, modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp))
            }

            if (working) {
                Surface(
                    onClick = actions::stopWork,
                    color = MaterialTheme.colorScheme.errorContainer,
                    contentColor = MaterialTheme.colorScheme.onErrorContainer,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(Modifier.padding(horizontal = 14.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(LemoIcons.Stop, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(
                            "Lemo está usando el teléfono${if (workingLabel.isNotBlank()) " · $workingLabel" else ""}. Toca para detener.",
                            style = MaterialTheme.typography.labelMedium,
                        )
                    }
                }
            }

            LazyColumn(
                state = listState,
                modifier = Modifier.weight(1f).fillMaxWidth(),
                contentPadding = PaddingValues(12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (chat.items.isEmpty() && !chat.loading) {
                    item(key = "empty") {
                        Text(
                            when {
                                group != null -> "Aquí hablas con ${joinNames(members)}."
                                bot != null -> "Aquí hablas con ${bot.name}."
                                else -> "Pídele algo a Lemo."
                            } + " Con «Ver la pantalla» o «Controlar el teléfono» encendidos aquí arriba, puede mirar y " +
                                "usar tu móvil cuando se lo pidas (p. ej. «¿qué ves en mi pantalla?», «abre WhatsApp»).",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                itemsIndexed(chat.items, key = { _, item -> item.key }) { i, item ->
                    ChatItemView(
                        item = item, onDownload = vm::downloadFile, onOpen = vm::openFile, media = media, compact = true,
                        onUndoMemories = vm::undoMemories, onOpenChat = vm::openLinked, who = chat.items.nameAt(i), bots = bots,
                    )
                }
            }

            val speaking by vm.speaking.collectAsStateWithLifecycle()
            val call by vm.call.collectAsStateWithLifecycle()
            if (call.active) {
                CallBar(call, onInterrupt = vm::interruptCall, onVoiceInterrupt = vm::setVoiceInterrupt, onHangUp = { vm.hangUpCall() })
            } else {
                SpeechBar(speaking, onSkip = vm::skipSpeech, onMute = vm::muteSpeech)
            }
            val status = chat.status ?: if (chat.busy && pending.none { it.second == null } && forms.none { it.second == null }) chat.speaker?.let { "Turno de ${it.name}" } ?: "Pensando…" else null
            ErrandsBar(errandsIn(chat.sessionId, errands), onOpen = { vm.openLinked(it.chat) }, onStop = vm::stopErrand, compact = true)
            pending.forEach { (approval, errand) ->
                ApprovalCard(approval = approval, onAnswer = vm::respondApproval, errand = errand)
            }
            forms.forEach { (form, errand) ->
                SecureFormCard(form = form, onSubmit = { id, values -> vm.submitSecureForm(id, values) }, errand = errand)
            }

            MentionBar(input, all, group, chat.sessionId)
            WhoWorks(status, look = chat.speaker?.let { who -> members.find { it.id == who.id } }?.look ?: LocalLook.current, size = 46.dp)
            Row(
                verticalAlignment = Alignment.Bottom,
                modifier = Modifier.fillMaxWidth().padding(start = 8.dp, end = 8.dp, top = 4.dp, bottom = 8.dp),
            ) {
                TextField(
                    value = input.value,
                    onValueChange = input.onValueChange,
                    placeholder = { Text(writeTo(bot, group), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    maxLines = 4,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Send),
                    keyboardActions = KeyboardActions(onSend = { vm.sendMessage() }),
                    shape = RoundedCornerShape(22.dp),
                    colors = TextFieldDefaults.colors(
                        focusedIndicatorColor = Color.Transparent,
                        unfocusedIndicatorColor = Color.Transparent,
                        disabledIndicatorColor = Color.Transparent,
                    ),
                    modifier = Modifier.weight(1f),
                )
                Spacer(Modifier.width(6.dp))
                // Con Lemo trabajando: si hay algo escrito, Enviar (va en cola); si no, Detener.
                if (chat.busy && input.text.isBlank() && !chat.sending) {
                    FilledIconButton(
                        onClick = actions::stopWork,
                        modifier = Modifier.size(48.dp),
                        colors = IconButtonDefaults.filledIconButtonColors(
                            containerColor = MaterialTheme.colorScheme.errorContainer,
                            contentColor = MaterialTheme.colorScheme.onErrorContainer,
                        ),
                    ) {
                        Icon(LemoIcons.Stop, contentDescription = "Detener")
                    }
                } else {
                    FilledIconButton(
                        onClick = vm::sendMessage,
                        enabled = input.text.isNotBlank() && !chat.sending && !chat.preparing,
                        modifier = Modifier.size(48.dp),
                    ) {
                        Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Enviar")
                    }
                }
            }
        }
    }
}
