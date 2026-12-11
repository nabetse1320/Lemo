package app.lemo.android.ui

import android.app.Application
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.SharedPreferences
import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.ui.graphics.asImageBitmap
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import app.lemo.android.data.HostConfig
import app.lemo.android.data.LemoRepository
import app.lemo.android.data.LinkState
import app.lemo.android.data.LiveEvent
import app.lemo.android.data.appRepository
import app.lemo.android.files.FileDownloader
import app.lemo.android.files.SavedFile
import app.lemo.android.net.LemoException
import app.lemo.android.protocol.AgentEvent
import app.lemo.android.service.BackgroundAlerts
import app.lemo.android.protocol.PAIR_CODE_LENGTH
import app.lemo.android.protocol.PairLink
import app.lemo.android.protocol.PendingApproval
import app.lemo.android.protocol.SessionDetail
import app.lemo.android.protocol.SessionSummary
import app.lemo.android.protocol.SharedFile
import app.lemo.android.protocol.normalizePairCode
import app.lemo.android.protocol.parseHostAddress
import app.lemo.android.protocol.parsePairLink
import app.lemo.android.voice.Speaker
import app.lemo.android.voice.SpeechInput
import java.text.SimpleDateFormat
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Estado de la app y reglas de la conversación. Traduce los eventos del host a la UI igual que
 * src/renderer/chat.ts y src/renderer/index.ts del escritorio.
 */
class AppViewModel(application: Application) : AndroidViewModel(application) {
    private val repo: LemoRepository = appRepository(application)
    private val speech = SpeechInput(application)
    private val speaker by lazy { Speaker(application) }
    private val fileHelper = FileDownloader(application)
    private val prefs: SharedPreferences =
        application.getSharedPreferences("lemo_prefs", Context.MODE_PRIVATE)

    val config: StateFlow<HostConfig?> = repo.config
    val link: StateFlow<LinkState> = repo.link

    private val _screen = MutableStateFlow(if (repo.config.value == null) Screen.Pairing else Screen.Sessions)
    val screen: StateFlow<Screen> = _screen.asStateFlow()

    private val _pairing = MutableStateFlow(PairingUi())
    val pairing: StateFlow<PairingUi> = _pairing.asStateFlow()

    /** Enlace de emparejamiento recibido con el móvil ya emparejado: pide confirmación antes. */
    private val _pendingLink = MutableStateFlow<PairLink?>(null)
    val pendingLink: StateFlow<PairLink?> = _pendingLink.asStateFlow()

    /** Portátil de la configuración actual; si cambia, se descarta lo mostrado del anterior. */
    private var pairedHostId: String? = repo.config.value?.hostId

    private val _sessions = MutableStateFlow(SessionsUi())
    val sessions: StateFlow<SessionsUi> = _sessions.asStateFlow()

    private val _chat = MutableStateFlow(ChatUi())
    val chat: StateFlow<ChatUi> = _chat.asStateFlow()

    /** Permisos pendientes de todas las conversaciones (clave: id del permiso). */
    private val _approvals = MutableStateFlow<Map<String, PendingApproval>>(emptyMap())
    val approvals: StateFlow<Map<String, PendingApproval>> = _approvals.asStateFlow()

    private val _speakReplies = MutableStateFlow(prefs.getBoolean(KEY_SPEAK, false))
    val speakReplies: StateFlow<Boolean> = _speakReplies.asStateFlow()

    /** «Avisos con la app cerrada»: true/false, o null si el usuario aún no ha decidido. */
    private val _backgroundAlerts = MutableStateFlow(BackgroundAlerts.preference(application))
    val backgroundAlerts: StateFlow<Boolean?> = _backgroundAlerts.asStateFlow()

    private val _toasts = MutableSharedFlow<String>(extraBufferCapacity = 8)

    /** Mensajes breves para la barra inferior (errores, avisos). */
    val toasts: SharedFlow<String> = _toasts.asSharedFlow()

    /** Clave de la burbuja de Lemo que se está escribiendo (null si no hay). */
    private var streamKey: Long? = null

    /** Se envió un mensaje en una conversación nueva: el primer evento con id la adopta. */
    private var sendingNew = false
    private var keySeq = 1L
    private var loadJob: Job? = null

    init {
        viewModelScope.launch { repo.config.collect { onConfigChanged(it) } }
        viewModelScope.launch { repo.events.collect { onLiveEvent(it) } }
        if (repo.config.value != null) refreshAll()
    }

    // ---------- Emparejamiento ----------

    fun onAddressChange(value: String) {
        _pairing.update { it.copy(address = value, probe = null, error = null) }
    }

    fun onCodeChange(value: String) {
        _pairing.update { it.copy(code = value.uppercase().take(12), error = null) }
    }

    /** Paso 1: sondeo sin confianza para obtener la huella del certificado. */
    fun probeHost() {
        val address = parseHostAddress(_pairing.value.address)
        if (address == null) {
            _pairing.update { it.copy(error = "Escribe la dirección del portátil, por ejemplo 192.168.1.20.") }
            return
        }
        _pairing.update { it.copy(probing = true, probe = null, error = null) }
        viewModelScope.launch {
            try {
                val probe = repo.probe(address)
                _pairing.update { it.copy(probing = false, probe = probe) }
            } catch (e: LemoException) {
                _pairing.update { it.copy(probing = false, error = e.message) }
            }
        }
    }

    /** Paso 2: emparejar con el código, ya fijado el certificado comprobado por el usuario. */
    fun pairHost() {
        val probe = _pairing.value.probe ?: return
        val code = normalizePairCode(_pairing.value.code)
        if (code.length != PAIR_CODE_LENGTH) {
            _pairing.update { it.copy(error = "El código tiene 8 caracteres (letras y números).") }
            return
        }
        _pairing.update { it.copy(pairing = true, error = null) }
        viewModelScope.launch {
            try {
                repo.pair(probe, code)
                _pairing.value = PairingUi()
            } catch (e: LemoException) {
                _pairing.update { it.copy(pairing = false, error = e.message) }
            }
        }
    }

    fun forgetHost() {
        viewModelScope.launch { repo.unpair() }
    }

    /**
     * Enlace o QR lemo://pair leído por la cámara del móvil o por el escáner de la app. Sin
     * portátil emparejado empareja directamente; si ya hay uno, la pantalla pide confirmar antes.
     */
    fun onPairLinkText(text: String) {
        val link = parsePairLink(text)
        if (link == null) {
            if (repo.config.value == null) {
                _pairing.update { it.copy(error = "Ese QR no es de Lemo.") }
            } else {
                toast("Ese QR no es de Lemo.")
            }
            return
        }
        if (repo.config.value != null) _pendingLink.value = link else startPairLink(link)
    }

    /** El usuario confirma emparejar de nuevo con el portátil del enlace pendiente. */
    fun confirmPendingLink() {
        val link = _pendingLink.value ?: return
        _pendingLink.value = null
        startPairLink(link)
    }

    fun cancelPendingLink() {
        _pendingLink.value = null
    }

    private fun startPairLink(link: PairLink) {
        _pairing.update { it.copy(pairing = true, probe = null, error = null) }
        viewModelScope.launch {
            try {
                repo.pairWithLink(link)
                _pairing.value = PairingUi()
            } catch (e: LemoException) {
                if (repo.config.value == null) {
                    _pairing.update { it.copy(pairing = false, error = e.message) }
                } else {
                    // Ya había un portátil: el emparejamiento falló y la pantalla actual no lo muestra.
                    _pairing.value = PairingUi()
                    toast(e.message)
                }
            }
        }
    }

    private fun onConfigChanged(config: HostConfig?) {
        // Sin portátil no hay nada que vigilar: el servicio de avisos se para. Con uno, se arranca si está activado.
        if (config == null) {
            BackgroundAlerts.stop(getApplication<Application>())
        } else if (_backgroundAlerts.value == true) {
            BackgroundAlerts.start(getApplication<Application>())
        }
        if (config == null) {
            pairedHostId = null
            loadJob?.cancel()
            streamKey = null
            sendingNew = false
            speaker.stop()
            _screen.value = Screen.Pairing
            _sessions.value = SessionsUi()
            _chat.value = ChatUi()
            _approvals.value = emptyMap()
        } else if (config.hostId != pairedHostId) {
            // Emparejado con otro portátil (o el primero): se descarta todo lo del anterior.
            pairedHostId = config.hostId
            loadJob?.cancel()
            streamKey = null
            sendingNew = false
            speaker.stop()
            _sessions.value = SessionsUi()
            _chat.value = ChatUi()
            _approvals.value = emptyMap()
            _screen.value = Screen.Sessions
            refreshAll()
        } else if (_screen.value == Screen.Pairing) {
            _screen.value = Screen.Sessions
            refreshAll()
        }
    }

    // ---------- Lista de conversaciones ----------

    fun refreshAll() {
        refreshSessions()
        refreshBrain()
    }

    fun refreshSessions() {
        _sessions.update { it.copy(refreshing = true) }
        viewModelScope.launch {
            try {
                val items = repo.listSessions().sortedByDescending { it.updatedAt }
                _sessions.update { it.copy(items = items, refreshing = false, loaded = true, error = null) }
            } catch (e: LemoException) {
                // Si ya hay lista, el fallo se avisa sin borrarla; si no, la pantalla muestra el error.
                if (_sessions.value.items.isNotEmpty()) toast(e.message)
                _sessions.update { it.copy(refreshing = false, loaded = true, error = e.message) }
            }
        }
    }

    /** Estado del cerebro: aviso de configuración, permisos pendientes y conversaciones ocupadas. */
    fun refreshBrain() {
        viewModelScope.launch {
            try {
                val status = repo.brainStatus()
                _approvals.value = status.approvals.associateBy { it.id }
                _sessions.update { it.copy(brain = status) }
                val open = _chat.value.sessionId
                if (open != null && open in status.busy) _chat.update { it.copy(busy = true) }
            } catch (e: LemoException) {
                // El estado del cerebro es secundario: si falla, la lista sigue sirviendo.
            }
        }
    }

    fun deleteSession(id: String) {
        viewModelScope.launch {
            try {
                repo.deleteSession(id)
                _sessions.update { st -> st.copy(items = st.items.filterNot { it.id == id }) }
            } catch (e: LemoException) {
                toast(e.message)
            }
        }
    }

    // ---------- Conversación ----------

    /** Abre una conversación guardada (sessionId) o una nueva (null). */
    fun openChat(sessionId: String?) {
        loadJob?.cancel()
        streamKey = null
        sendingNew = false
        speaker.stop()
        val summary: SessionSummary? = sessionId?.let { id -> _sessions.value.items.find { it.id == id } }
        val brain = _sessions.value.brain
        _chat.value = ChatUi(
            sessionId = sessionId,
            title = summary?.title?.takeIf { it.isNotBlank() } ?: if (sessionId == null) NEW_TITLE else "Conversación",
            subtitle = subtitleFor(summary?.provider ?: brain?.provider, summary?.model ?: brain?.model),
            loading = sessionId != null,
        )
        _screen.value = Screen.Chat
        if (sessionId != null) loadJob = viewModelScope.launch { loadSession(sessionId) }
        refreshBrain()
    }

    /** Vuelve a la lista. La conversación deja de recibir eventos en pantalla hasta volver a abrirla. */
    fun backToSessions() {
        loadJob?.cancel()
        streamKey = null
        sendingNew = false
        speaker.stop()
        _chat.value = ChatUi()
        _screen.value = Screen.Sessions
        refreshSessions()
    }

    private suspend fun loadSession(id: String) {
        try {
            val detail = repo.getSession(id)
            if (_chat.value.sessionId != id) return
            _chat.update { it.copy(loading = false, title = detail.title.ifBlank { it.title }, items = detail.toItems()) }
        } catch (e: LemoException) {
            if (_chat.value.sessionId != id) return
            _chat.update { it.copy(loading = false, items = listOf(ChatItem.Error(nextKey(), e.message ?: ""))) }
        }
    }

    private fun SessionDetail.toItems(): List<ChatItem> = buildList {
        add(ChatItem.Note(nextKey(), "Conversación del ${formatDate(createdAt)}"))
        for (turn in messages) {
            if (turn.role == "user") {
                add(ChatItem.User(nextKey(), turn.text))
            } else {
                add(ChatItem.Lemo(nextKey(), turn.text, streaming = false, files = emptyList()))
            }
        }
    }

    fun onInputChange(value: String) {
        _chat.update { it.copy(input = value) }
    }

    fun sendMessage() {
        val current = _chat.value
        val text = current.input.trim()
        if (text.isEmpty() || current.busy || current.sending) return
        speaker.stop()
        streamKey = null
        val sid = current.sessionId
        if (sid == null) sendingNew = true
        val userKey = nextKey()
        _chat.update {
            it.copy(
                input = "",
                busy = true,
                status = null,
                sending = true,
                items = it.items + ChatItem.User(userKey, text),
            )
        }
        viewModelScope.launch {
            try {
                val returned = repo.sendMessage(sid, text)
                sendingNew = false
                _chat.update { c -> c.copy(sending = false, sessionId = c.sessionId ?: returned) }
            } catch (e: LemoException) {
                sendingNew = false
                if (e.status == 409 && e.code == "busy") {
                    // Ya está respondiendo: no se pierde el texto.
                    toast(e.message)
                    _chat.update { c -> c.copy(sending = false, busy = true, input = restoreInput(c.input, text), items = c.items.filterNot { it.key == userKey }) }
                } else {
                    _chat.update { c ->
                        c.copy(
                            sending = false,
                            busy = false,
                            status = null,
                            input = restoreInput(c.input, text),
                            items = c.items.filterNot { it.key == userKey } + ChatItem.Error(nextKey(), e.message ?: ""),
                        )
                    }
                }
            }
        }
    }

    private fun restoreInput(current: String, text: String): String = if (current.isBlank()) text else current

    /** Detiene la respuesta en curso (POST /v1/agent/stop). */
    fun stopGeneration() {
        val sid = _chat.value.sessionId ?: return
        speaker.stop()
        viewModelScope.launch {
            try {
                repo.stop(sid)
            } catch (e: LemoException) {
                toast(e.message)
            }
            streamKey = null
            sendingNew = false
            _chat.update { it.copy(busy = false, status = null) }
        }
    }

    fun respondApproval(id: String, allow: Boolean) {
        val previous = _approvals.value[id]
        _approvals.update { it - id }
        viewModelScope.launch {
            try {
                repo.respondApproval(id, allow)
            } catch (e: LemoException) {
                // 404: ya no estaba pendiente (se resolvió en otro sitio); no hay nada que volver a mostrar.
                if (e.status != 404) {
                    if (previous != null) _approvals.update { it + (id to previous) }
                    toast(e.message)
                }
            }
        }
    }

    // ---------- Archivos compartidos ----------

    fun downloadFile(itemKey: Long, fileId: String) {
        val file = findFile(itemKey, fileId)?.file ?: return
        setDownload(itemKey, fileId, DownloadState.Running(0f))
        viewModelScope.launch {
            try {
                val saved = repo.download(file) { progress ->
                    setDownload(itemKey, fileId, DownloadState.Running(progress))
                }
                setDownload(itemKey, fileId, DownloadState.Saved(saved))
            } catch (e: LemoException) {
                setDownload(itemKey, fileId, DownloadState.Failed(e.message ?: "No se pudo descargar."))
            }
        }
    }

    fun openFile(saved: SavedFile) {
        try {
            getApplication<Application>().startActivity(fileHelper.openIntent(saved))
        } catch (e: ActivityNotFoundException) {
            toast("No hay ninguna app para abrir este archivo.")
        }
    }

    private fun findFile(itemKey: Long, fileId: String): FileItem? =
        (_chat.value.items.find { it.key == itemKey } as? ChatItem.Lemo)?.files?.find { it.id == fileId }

    private fun setDownload(itemKey: Long, fileId: String, state: DownloadState) {
        _chat.update { c ->
            c.copy(items = c.items.map { item ->
                if (item is ChatItem.Lemo && item.key == itemKey) {
                    item.copy(files = item.files.map { f -> if (f.id == fileId) f.copy(download = state) else f })
                } else {
                    item
                }
            })
        }
    }

    // ---------- Dictado y voz ----------

    /** Empieza el dictado; el texto reconocido rellena el campo de entrada. */
    fun startDictation() {
        if (!speech.isAvailable()) {
            toast("Este móvil no tiene reconocimiento de voz disponible.")
            return
        }
        val base = _chat.value.input.trimEnd().let { if (it.isEmpty()) "" else "$it " }
        _chat.update { it.copy(listening = true) }
        speech.start(
            SpeechInput.Callbacks(
                onPartial = { text -> _chat.update { it.copy(input = base + text) } },
                onResult = { text -> _chat.update { it.copy(input = base + text) } },
                onEnd = { _chat.update { it.copy(listening = false) } },
                onError = { message -> toast(message) },
            ),
        )
    }

    fun stopDictation() {
        speech.stop()
    }

    fun setSpeakReplies(on: Boolean) {
        prefs.edit().putBoolean(KEY_SPEAK, on).apply()
        _speakReplies.value = on
        if (!on) speaker.stop()
    }

    /** Activa o desactiva los avisos con la app cerrada (arranca o para el servicio). */
    fun setBackgroundAlerts(on: Boolean) {
        val app = getApplication<Application>()
        BackgroundAlerts.save(app, on)
        _backgroundAlerts.value = on
        if (on) {
            if (repo.config.value != null) BackgroundAlerts.start(app)
        } else {
            BackgroundAlerts.stop(app)
        }
    }

    /** Un aviso pide abrir la conversación (toque en la notificación). */
    fun openFromNotification(sessionId: String) {
        if (sessionId.isEmpty() || repo.config.value == null) return
        openChat(sessionId)
    }

    // ---------- Vista previa de la pantalla ----------

    fun toggleScreenExpanded() {
        _chat.update { c -> c.copy(screen = c.screen?.copy(expanded = !c.screen.expanded)) }
    }

    fun dismissScreenPreview() {
        _chat.update { it.copy(screen = null, screenDismissed = true) }
    }

    private fun showRemoteScreen(sid: String, event: AgentEvent.RemoteScreen) {
        viewModelScope.launch {
            val bitmap = withContext(Dispatchers.Default) { decodeDataUrl(event.dataUrl) } ?: return@launch
            _chat.update { c ->
                if (c.screenDismissed || c.sessionId != sid) {
                    c
                } else {
                    c.copy(
                        screen = ScreenPreview(
                            bitmap = bitmap,
                            hostName = event.hostName.ifBlank { "tu host" },
                            width = event.width,
                            height = event.height,
                            expanded = c.screen?.expanded ?: false,
                        ),
                    )
                }
            }
        }
    }

    // ---------- Eventos ----------

    private fun onLiveEvent(live: LiveEvent) {
        when (val event = live.event) {
            AgentEvent.Resync -> {
                refreshAll()
                reloadOpenChat()
            }
            // Al volver a primer plano: el flujo reproduce lo perdido; solo refrescamos permisos y lista.
            AgentEvent.Resumed -> refreshAll()
            is AgentEvent.SessionUpdated -> onSessionUpdated(event.session)
            is AgentEvent.ApprovalRequest -> _approvals.update {
                it + (event.id to PendingApproval(event.id, live.sessionId, event.summary, System.currentTimeMillis(), event.kind))
            }
            is AgentEvent.ApprovalResolved -> _approvals.update { it - event.id }
            // Los avisos y los cambios de tareas no van al chat (los avisos los muestra el sistema).
            is AgentEvent.Notification, AgentEvent.TasksChanged -> Unit
            else -> applyToChat(live.sessionId, event)
        }
    }

    private fun onSessionUpdated(session: SessionSummary) {
        _sessions.update { st ->
            st.copy(items = (listOf(session) + st.items.filterNot { it.id == session.id }).sortedByDescending { it.updatedAt })
        }
        if (_chat.value.sessionId == session.id && session.title.isNotBlank()) {
            _chat.update { it.copy(title = session.title) }
        }
    }

    private fun reloadOpenChat() {
        val id = _chat.value.sessionId ?: return
        streamKey = null
        loadJob?.cancel()
        loadJob = viewModelScope.launch { loadSession(id) }
    }

    /** Aplica un evento de conversación a la pantalla, si es la que está abierta. */
    private fun applyToChat(sid: String, event: AgentEvent) {
        val open = _chat.value.sessionId
        if (open == null) {
            // Conversación nueva: el primer evento con id la adopta.
            if (!sendingNew || sid.isEmpty()) return
            _chat.update { it.copy(sessionId = sid) }
        } else if (sid != open) {
            return
        }

        when (event) {
            is AgentEvent.State -> {
                val busy = event.state in BUSY_STATES
                _chat.update { it.copy(busy = busy, status = if (busy) it.status else null) }
            }
            is AgentEvent.TextDelta -> appendDelta(event.text)
            is AgentEvent.Progress -> _chat.update { it.copy(status = event.text) }
            is AgentEvent.Action -> _chat.update { it.copy(status = "⚙ ${event.label}") }
            is AgentEvent.MessageDone -> finishMessage(event.text)
            is AgentEvent.RemoteScreen -> showRemoteScreen(sid, event)
            is AgentEvent.ScreenTarget -> changeScreenTarget(event.target, event.label)
            is AgentEvent.FileShared -> addFile(event.file)
            is AgentEvent.ConversationReset -> resetChat(event.reason)
            is AgentEvent.Notice -> addItem(ChatItem.Note(nextKey(), event.text))
            is AgentEvent.Error -> {
                streamKey = null
                sendingNew = false
                _chat.update { it.copy(busy = false, status = null, items = it.items + ChatItem.Error(nextKey(), event.message)) }
            }
            else -> Unit
        }
    }

    private fun appendDelta(text: String) {
        val key = streamKey ?: startStream()
        mutateLemo(key) { it.copy(text = it.text + text) }
        _chat.update { it.copy(busy = true) }
    }

    /** Burbuja nueva de Lemo que se rellena con fragmentos. */
    private fun startStream(): Long {
        val key = nextKey()
        streamKey = key
        addItem(ChatItem.Lemo(key, "", streaming = true, files = emptyList()))
        return key
    }

    private fun finishMessage(text: String) {
        val key = streamKey
        streamKey = null
        if (key != null) {
            mutateLemo(key) { it.copy(text = text, streaming = false) }
            // Una burbuja vacía (sin texto ni archivos) se quita.
            _chat.update { c ->
                c.copy(items = c.items.filterNot { it is ChatItem.Lemo && it.key == key && it.text.isBlank() && it.files.isEmpty() })
            }
        } else if (text.isNotBlank()) {
            addItem(ChatItem.Lemo(nextKey(), text, streaming = false, files = emptyList()))
        }
        _chat.update { it.copy(busy = false, status = null) }
        sendingNew = false
        if (_speakReplies.value) speaker.speak(text)
    }

    private fun addFile(file: SharedFile) {
        val key = streamKey ?: startStream()
        mutateLemo(key) { it.copy(files = it.files + FileItem(id = file.id, file = file)) }
    }

    private fun changeScreenTarget(target: String, label: String) {
        val previous = _chat.value.screenTarget
        _chat.update { it.copy(screenTarget = target) }
        if (previous != null && previous != target) {
            addItem(ChatItem.Note(nextKey(), "Ahora uso la pantalla de $label"))
        }
    }

    private fun resetChat(reason: String) {
        loadJob?.cancel()
        streamKey = null
        sendingNew = false
        speaker.stop()
        _chat.update {
            it.copy(
                sessionId = null,
                title = NEW_TITLE,
                items = listOf(ChatItem.Note(nextKey(), reason)),
                busy = false,
                status = null,
                screen = null,
                screenDismissed = false,
                screenTarget = null,
            )
        }
    }

    private fun addItem(item: ChatItem) {
        _chat.update { it.copy(items = it.items + item) }
    }

    private fun mutateLemo(key: Long, transform: (ChatItem.Lemo) -> ChatItem.Lemo) {
        _chat.update { c ->
            c.copy(items = c.items.map { item -> if (item is ChatItem.Lemo && item.key == key) transform(item) else item })
        }
    }

    // ---------- Utilidades ----------

    /** Muestra un aviso breve en la parte inferior (lo usa la interfaz). */
    fun showMessage(message: String) = toast(message)

    private fun toast(message: String?) {
        viewModelScope.launch { _toasts.emit(message?.takeIf { it.isNotBlank() } ?: "Algo salió mal.") }
    }

    private fun nextKey(): Long = keySeq++

    private fun formatDate(millis: Long): String {
        if (millis <= 0L) return "fecha desconocida"
        return SimpleDateFormat("d 'de' MMMM yyyy, HH:mm", Locale.forLanguageTag("es-CO")).format(millis)
    }

    private fun subtitleFor(provider: String?, model: String?): String =
        listOfNotNull(provider?.takeIf { it.isNotBlank() }, model?.takeIf { it.isNotBlank() }).joinToString(" · ")

    private fun decodeDataUrl(dataUrl: String): androidx.compose.ui.graphics.ImageBitmap? {
        val comma = dataUrl.indexOf(',')
        if (comma < 0) return null
        return try {
            val bytes = Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT)
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
        } catch (e: IllegalArgumentException) {
            null
        }
    }

    override fun onCleared() {
        speech.release()
        speaker.shutdown()
        super.onCleared()
    }

    private companion object {
        const val KEY_SPEAK = "speak_replies"
        const val NEW_TITLE = "Nueva conversación"

        /** Estados en los que Lemo está ocupado (mismo criterio que el escritorio). */
        val BUSY_STATES = setOf("thinking", "talking", "working")
    }
}
