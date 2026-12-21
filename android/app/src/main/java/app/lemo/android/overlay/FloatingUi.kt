package app.lemo.android.overlay

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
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
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import app.lemo.android.ui.CallBar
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
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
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
import app.lemo.android.ui.LemoAvatar
import app.lemo.android.ui.LemoIcons
import app.lemo.android.ui.StatusLine

/** Contenido de la ventana flotante: burbuja o chat compacto, con la misma conversación que la app. */
@Composable
fun FloatingLemo(vm: AppViewModel, window: OverlayWindow, actions: FloatingActions) {
    val chat by vm.chat.collectAsStateWithLifecycle()
    val approvals by vm.approvals.collectAsStateWithLifecycle()
    val phone by PhoneMode.state.collectAsStateWithLifecycle()
    val pending = chat.sessionId?.let { id -> approvals.values.filter { it.sessionId == id } }.orEmpty()
    val secureForms by vm.secureForms.collectAsStateWithLifecycle()
    val forms = chat.sessionId?.let { id -> secureForms.values.filter { it.sessionId == id } }.orEmpty()
    // Último mensaje de Lemo ya leído en el chat (para la vista previa junto a la burbuja).
    var seenKey by remember { mutableStateOf<Long?>(null) }
    val lastLemo = chat.items.lastOrNull { it is ChatItem.Lemo } as? ChatItem.Lemo
    val call by vm.call.collectAsStateWithLifecycle()

    // Un permiso que espera respuesta abre el chat para que se vea.
    LaunchedEffect(pending.size, forms.size) {
        if (pending.isNotEmpty() || forms.isNotEmpty()) window.expand()
    }
    // Con un formulario seguro abierto, Android no deja capturar la ventana flotante.
    LaunchedEffect(forms.isNotEmpty()) { window.setSecure(forms.isNotEmpty()) }
    LaunchedEffect(window.expanded, lastLemo?.key) {
        if (window.expanded) seenKey = lastLemo?.key
    }

    if (window.expanded) {
        FloatingPanel(vm, window, actions, phone.workingSession != null, phone.workingLabel)
    } else {
        val preview = lastLemo?.takeIf { !it.streaming && it.key != seenKey && it.text.isNotBlank() }?.text
        FloatingBubble(
            busy = chat.busy || phone.workingSession != null,
            working = phone.workingSession != null,
            workingLabel = phone.workingLabel,
            preview = preview,
            hasApproval = pending.isNotEmpty() || forms.isNotEmpty(),
            callStatus = if (call.active) call.status else null,
            onHangUp = { vm.hangUpCall() },
            window = window,
            onOpen = {
                vm.ensureFloatingChat()
                window.expand()
            },
            onStop = actions::stopWork,
        )
    }
}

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
    window: OverlayWindow,
    onOpen: () -> Unit,
    onStop: () -> Unit,
) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(6.dp)) {
        Box(
            Modifier
                .size(60.dp)
                .shadow(8.dp, CircleShape)
                .background(MaterialTheme.colorScheme.surface, CircleShape)
                .border(
                    width = if (working) 3.dp else 1.dp,
                    color = if (working) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary.copy(alpha = 0.4f),
                    shape = CircleShape,
                )
                .pointerInput(Unit) {
                    detectDragGestures(
                        onDragEnd = { window.snapBubble() },
                        onDrag = { change, drag ->
                            change.consume()
                            window.moveBy(drag.x, drag.y)
                        },
                    )
                }
                .clickable(onClick = onOpen),
            contentAlignment = Alignment.Center,
        ) {
            LemoAvatar(size = 48.dp, busy = busy, description = "Abrir el chat de Lemo")
            if (hasApproval) {
                Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .size(14.dp)
                        .background(MaterialTheme.colorScheme.error, CircleShape),
                )
            }
        }
        if (working) {
            Spacer(Modifier.width(6.dp))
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
            Spacer(Modifier.width(6.dp))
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
        } else if (preview != null) {
            Spacer(Modifier.width(6.dp))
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
}

@Composable
private fun FloatingPanel(
    vm: AppViewModel,
    window: OverlayWindow,
    actions: FloatingActions,
    working: Boolean,
    workingLabel: String,
) {
    val chat by vm.chat.collectAsStateWithLifecycle()
    val approvals by vm.approvals.collectAsStateWithLifecycle()
    val pending = chat.sessionId?.let { id -> approvals.values.filter { it.sessionId == id } }.orEmpty()
    val secureForms by vm.secureForms.collectAsStateWithLifecycle()
    val forms = chat.sessionId?.let { id -> secureForms.values.filter { it.sessionId == id } }.orEmpty()
    val listState = rememberLazyListState()
    LaunchedEffect(chat.items.size, chat.items.lastOrNull()) {
        if (chat.items.isNotEmpty()) listState.scrollToItem(chat.items.lastIndex)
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
                    .background(MaterialTheme.colorScheme.primary.copy(alpha = 0.08f))
                    .pointerInput(Unit) {
                        detectDragGestures { change, drag ->
                            change.consume()
                            window.moveBy(drag.x, drag.y)
                        }
                    }
                    .padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
            ) {
                LemoAvatar(size = 30.dp, busy = chat.busy)
                Spacer(Modifier.width(8.dp))
                Column(Modifier.weight(1f)) {
                    Text(chat.title, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(
                        if (chat.busy) "Pensando…" else "Lemo flotante",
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
                IconButton(onClick = { vm.openChat(null) }, enabled = !chat.busy) {
                    Icon(Icons.Filled.Add, contentDescription = "Nueva conversación")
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
                            "Pídele algo a Lemo. Si encendiste «Ver la pantalla» o «Controlar el teléfono», puede mirar y usar tu móvil " +
                                "cuando se lo pidas (p. ej. «¿qué ves en mi pantalla?», «abre WhatsApp»).",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                items(chat.items, key = { it.key }) { item ->
                    ChatItemView(item = item, onDownload = vm::downloadFile, onOpen = vm::openFile)
                }
            }

            val speaking by vm.speaking.collectAsStateWithLifecycle()
            val call by vm.call.collectAsStateWithLifecycle()
            if (call.active) {
                CallBar(call, onInterrupt = vm::interruptCall, onHangUp = { vm.hangUpCall() })
            } else {
                SpeechBar(speaking, onSkip = vm::skipSpeech, onMute = vm::muteSpeech)
            }
            val status = chat.status ?: if (chat.busy && pending.isEmpty() && forms.isEmpty()) "Lemo está pensando…" else null
            if (status != null) StatusLine(status)
            pending.forEach { approval ->
                ApprovalCard(approval = approval, onAnswer = vm::respondApproval)
            }
            forms.forEach { form ->
                SecureFormCard(form = form, onSubmit = { id, values -> vm.submitSecureForm(id, values) })
            }

            Row(
                verticalAlignment = Alignment.Bottom,
                modifier = Modifier.fillMaxWidth().padding(start = 8.dp, end = 8.dp, top = 4.dp, bottom = 8.dp),
            ) {
                TextField(
                    value = chat.input,
                    onValueChange = vm::onInputChange,
                    placeholder = { Text("Pídele algo a Lemo…") },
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
                if (chat.busy && chat.input.isBlank() && !chat.sending) {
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
                        enabled = chat.input.isNotBlank() && !chat.sending,
                        modifier = Modifier.size(48.dp),
                    ) {
                        Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Enviar")
                    }
                }
            }
        }
    }
}
