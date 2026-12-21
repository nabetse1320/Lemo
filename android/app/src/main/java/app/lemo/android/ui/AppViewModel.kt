package app.lemo.android.ui

import android.app.Application
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.SharedPreferences
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import android.speech.SpeechRecognizer
import android.webkit.MimeTypeMap
import android.util.Base64
import androidx.compose.ui.graphics.ImageBitmap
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
import app.lemo.android.protocol.PendingSecureForm
import app.lemo.android.protocol.ScheduledTask
import app.lemo.android.protocol.SessionDetail
import app.lemo.android.protocol.SessionSummary
import app.lemo.android.protocol.SharedFile
import app.lemo.android.protocol.TasksResponse
import app.lemo.android.protocol.normalizePairCode
import app.lemo.android.protocol.parseHostAddress
import app.lemo.android.protocol.parsePairLink
import app.lemo.android.voice.SpeakState
import app.lemo.android.voice.Speaker
import app.lemo.android.voice.SpeechInput
import java.text.SimpleDateFormat
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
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

    private val _tasks = MutableStateFlow(TasksUi())

    /** Lista de tareas programadas (pantalla Tasks). */
    val tasks: StateFlow<TasksUi> = _tasks.asStateFlow()

    private val _taskDetail = MutableStateFlow(TaskDetailUi())

    /** Detalle de la tarea abierta y su historial (pantalla TaskDetail). */
    val taskDetail: StateFlow<TaskDetailUi> = _taskDetail.asStateFlow()

    /** Cambios de tareas agrupados: un refresco 500 ms después del último evento tasks_changed. */
    private var tasksChangedJob: Job? = null

    /** Sondeo del detalle cada 5 s mientras alguna ejecución esté en curso. */
    private var detailPollJob: Job? = null

    /** Permisos pendientes de todas las conversaciones (clave: id del permiso). */
    private val _approvals = MutableStateFlow<Map<String, PendingApproval>>(emptyMap())
    val approvals: StateFlow<Map<String, PendingApproval>> = _approvals.asStateFlow()

    /** Formularios seguros pendientes (solo la definición de los campos; los valores no se guardan). */
    private val _secureForms = MutableStateFlow<Map<String, PendingSecureForm>>(emptyMap())
    val secureForms: StateFlow<Map<String, PendingSecureForm>> = _secureForms.asStateFlow()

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
        viewModelScope.launch { watchStuckChat() }
    }

    /**
     * Red de seguridad: mientras el chat abierto está en «Pensando…», cada BUSY_CHECK_MS se pregunta
     * al portátil si sigue ocupado. Si ya terminó y no llegó la respuesta, refreshBrain() la recarga.
     */
    private suspend fun watchStuckChat() {
        while (true) {
            delay(BUSY_CHECK_MS)
            val chat = _chat.value
            if (chat.sessionId != null && chat.busy && !chat.sending && repo.isForeground && repo.config.value != null) {
                refreshBrain()
            }
        }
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
        if (config == null || config.hostId != pairedHostId) hangUpCall(null)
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
            _secureForms.value = emptyMap()
            resetTasks()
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
            _secureForms.value = emptyMap()
            resetTasks()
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
        refreshTasksIfShown()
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
    suspend fun brainModels(provider: String) = repo.brainModels(provider)

    suspend fun selectBrain(provider: String?, model: String, effort: String) {
        val status = repo.selectBrain(provider, model, effort)
        _sessions.update { it.copy(brain = status) }
        _chat.update { it.copy(subtitle = subtitleFor(status.provider, status.model)) }
        toast("IA del portátil actualizada · " + status.model)
    }

    suspend fun setBrainContextLimit(tokens: Long) {
        val status = repo.setBrainContextLimit(tokens)
        _sessions.update { it.copy(brain = status) }
    }

    fun refreshBrain() {
        viewModelScope.launch {
            try {
                val status = repo.brainStatus()
                _approvals.value = status.approvals.associateBy { it.id }
                status.secureForms?.let { forms -> _secureForms.value = forms.associateBy { it.id } }
                _sessions.update { it.copy(brain = status) }
                val chat = _chat.value
                val open = chat.sessionId
                if (open != null && open in status.busy) {
                    _chat.update { it.copy(busy = true) }
                } else if (open != null && chat.busy && !chat.sending && _chat.value.sessionId == open) {
                    // La pantalla sigue en «Pensando…» pero el portátil ya terminó: se perdieron eventos
                    // (conexión caída). Se recarga la conversación para mostrar la respuesta.
                    streamKey = null
                    sendingNew = false
                    _chat.update { it.copy(busy = false, status = null) }
                    reloadOpenChat()
                }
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
        if (sessionId == null || sessionId != _chat.value.sessionId) hangUpCall()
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

    /** Lemo flotante abre el chat: si la app no tiene ninguna conversación abierta, empieza una nueva. */
    fun ensureFloatingChat() {
        if (_screen.value != Screen.Chat && config.value != null) openChat(null)
    }

    /** Vuelve a la lista. La conversación deja de recibir eventos en pantalla hasta volver a abrirla. */
    fun backToSessions() {
        hangUpCall()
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

    /** Añade archivos elegidos (galería, archivos, cámara) al próximo mensaje. */
    fun addAttachments(uris: List<Uri>) {
        if (uris.isEmpty()) return
        viewModelScope.launch {
            val app = getApplication<Application>()
            val found = withContext(Dispatchers.IO) { uris.mapNotNull { describeAttachment(app, it) } }
            val tooBig = found.filter { it.size > MAX_ATTACHMENT_BYTES }
            if (tooBig.isNotEmpty()) toast("${tooBig.first().name} pesa más de 200 MB.")
            val ok = found.filter { it.size <= MAX_ATTACHMENT_BYTES }
            if (found.size < uris.size) toast("No pude abrir algún archivo.")
            _chat.update { c ->
                val all = c.attachments + ok
                if (all.size > MAX_ATTACHMENTS) toast("Puedes adjuntar como mucho $MAX_ATTACHMENTS archivos por mensaje.")
                c.copy(attachments = all.take(MAX_ATTACHMENTS))
            }
        }
    }

    fun removeAttachment(key: Long) {
        _chat.update { c -> c.copy(attachments = c.attachments.filterNot { it.key == key }) }
    }

    /** Nombre, tipo y tamaño de un archivo elegido. Si el sistema no da el tamaño, lo copia a la caché. */
    private fun describeAttachment(app: Application, uri: Uri): Attachment? = try {
        val resolver = app.contentResolver
        var name = ""
        var size = -1L
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cur ->
            if (cur.moveToFirst()) {
                val n = cur.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val s = cur.getColumnIndex(OpenableColumns.SIZE)
                if (n >= 0 && !cur.isNull(n)) name = cur.getString(n).orEmpty()
                if (s >= 0 && !cur.isNull(s)) size = cur.getLong(s)
            }
        }
        val mime = resolver.getType(uri).orEmpty()
        if (name.isBlank()) {
            val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime)
            name = "archivo-${System.currentTimeMillis()}" + (ext?.let { ".$it" } ?: "")
        }
        var finalUri = uri
        if (size < 0) {
            val dir = java.io.File(app.cacheDir, "adjuntos").apply { mkdirs() }
            val copy = java.io.File(dir, "${System.nanoTime()}-${name.replace('/', '_')}")
            val copied = resolver.openInputStream(uri)?.use { input -> copy.outputStream().use { input.copyTo(it) } }
            if (copied == null) throw java.io.IOException("No pude abrir el archivo.")
            size = copy.length()
            finalUri = Uri.fromFile(copy)
        }
        Attachment(nextKey(), finalUri.toString(), name, mime, size)
    } catch (e: Exception) {
        null
    }

    fun sendMessage() {
        val current = _chat.value
        submit(current.input.trim(), current.attachments, voiceCall = false)
    }

    /**
     * Envía un mensaje. voiceCall: lo dijo el usuario en una llamada; no toca lo escrito en la caja y,
     * si falla, no lo devuelve a ella.
     */
    private fun submit(text: String, files: List<Attachment>, voiceCall: Boolean) {
        val current = _chat.value
        if ((text.isEmpty() && files.isEmpty()) || current.sending) return
        val sid = current.sessionId
        // Con Lemo trabajando se puede escribir igual: el mensaje va en cola y lo lee en su siguiente
        // paso. En una conversación nueva aún sin id no hay dónde encolarlo.
        val queue = current.busy
        if (queue && sid == null) return
        if (!queue) {
            speaker.stop()
            streamKey = null
        }
        if (sid == null) sendingNew = true
        val userKey = nextKey()
        _chat.update {
            it.copy(
                input = if (voiceCall) it.input else "",
                busy = true,
                status = if (queue) it.status else null,
                sending = true,
                attachments = if (voiceCall) it.attachments else emptyList(),
                items = it.items + ChatItem.User(userKey, text, files, queued = queue),
            )
        }
        viewModelScope.launch {
            try {
                // Primero se suben los adjuntos a ~/Lemo/Recibidos; luego va el mensaje con sus rutas.
                val resolver = getApplication<Application>().contentResolver
                val uploaded = mutableListOf<Pair<String, String>>()
                for ((i, file) in files.withIndex()) {
                    val count = if (files.size > 1) " (${i + 1} de ${files.size})" else ""
                    _chat.update { it.copy(status = "Subiendo ${file.name} al portátil$count…") }
                    val result = repo.uploadAttachment(file.name, file.mime, file.size) {
                        try {
                            resolver.openInputStream(Uri.parse(file.uri))
                        } catch (e: SecurityException) {
                            null
                        } ?: throw java.io.IOException("No pude abrir ${file.name}.")
                    }
                    uploaded += result.path to file.mime
                }
                if (files.isNotEmpty()) _chat.update { it.copy(status = null) }
                val returned = repo.sendMessage(sid, text, uploaded, voiceCall, clientId = userKey.toString())
                sendingNew = false
                _chat.update { c ->
                    c.copy(
                        sending = false,
                        // Si quedó en cola, sigue trabajando; si no (terminó justo antes), es un turno nuevo.
                        busy = true,
                        sessionId = c.sessionId ?: returned.sessionId,
                        items = if (returned.queued) c.items else c.items.map { item ->
                            if (item is ChatItem.User && item.key == userKey) item.copy(queued = false) else item
                        },
                    )
                }
            } catch (e: LemoException) {
                sendingNew = false
                if (voiceCall) {
                    // En la llamada, lo dicho no vuelve a la caja: queda el aviso y se sigue escuchando.
                    _chat.update { c ->
                        c.copy(
                            sending = false,
                            // Si iba en cola, Lemo sigue con lo suyo aunque este mensaje no llegara.
                            busy = queue || (e.status == 409 && e.code == "busy"),
                            status = if (queue) c.status else null,
                            items = c.items.filterNot { it.key == userKey } + ChatItem.Error(nextKey(), e.message ?: ""),
                        )
                    }
                    callTick()
                } else if (e.status == 409 && e.code == "busy") {
                    // Ya está respondiendo: no se pierde el texto.
                    toast(e.message)
                    _chat.update { c -> c.copy(sending = false, busy = true, input = restoreInput(c.input, text), attachments = c.attachments.ifEmpty { files }, items = c.items.filterNot { it.key == userKey }) }
                } else {
                    _chat.update { c ->
                        c.copy(
                            sending = false,
                            busy = queue,
                            status = if (queue) c.status else null,
                            input = restoreInput(c.input, text),
                            attachments = c.attachments.ifEmpty { files },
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
        // Como en el escritorio: detener a Lemo en una llamada la cuelga.
        hangUpCall()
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

    fun respondApproval(id: String, allow: Boolean, choice: Int? = null) {
        val previous = _approvals.value[id]
        _approvals.update { it - id }
        callTick()
        viewModelScope.launch {
            try {
                repo.respondApproval(id, allow, choice)
            } catch (e: LemoException) {
                // 404: ya no estaba pendiente (se resolvió en otro sitio); no hay nada que volver a mostrar.
                if (e.status != 404) {
                    if (previous != null) _approvals.update { it + (id to previous) }
                    toast(e.message)
                }
            }
        }
    }

    /**
     * Manda lo que escribió el usuario en un formulario seguro (values = null: cancelar). Los valores
     * solo pasan por aquí hacia el portátil: no se guardan ni se registran.
     */
    fun submitSecureForm(id: String, values: Map<String, String>?, onFail: () -> Unit = {}) {
        val previous = _secureForms.value[id]
        _secureForms.update { it - id }
        viewModelScope.launch {
            try {
                repo.submitSecureForm(id, values)
            } catch (e: LemoException) {
                if (e.status != 404) {
                    if (previous != null) _secureForms.update { it + (id to previous) }
                    onFail()
                    toast(e.message)
                } else if (values != null) {
                    toast("Ese formulario ya no estaba pendiente.")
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
        if (_call.value.active) return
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
                onError = { message, _ -> toast(message) },
            ),
        )
    }

    fun stopDictation() {
        speech.stop()
    }

    // ---------- Llamada de voz ----------
    // Como src/renderer/call.ts del escritorio, sin interrumpir hablando: el reconocedor de Android
    // oiría la voz de Lemo por el altavoz. Para cortarle está «Interrumpir».

    private val _call = MutableStateFlow(CallUi())
    val call: StateFlow<CallUi> = _call.asStateFlow()
    private var callListening = false
    /** Escucha en curso; cambia al cancelarla o colgar, para ignorar sus avisos tardíos. */
    private var callListenId = 0
    private var callEmpty = 0
    private var callRetries = 0
    /** Lemo usó end_call: se cuelga en cuanto termine de leer la despedida. */
    private var callEndRequested = false
    /** «Interrumpir» mientras Lemo seguía trabajando: lo que falte de esa respuesta no se lee. */
    private var callSilenced = false
    private var callWatch: Job? = null

    /** Empieza la llamada (el permiso del micrófono lo pide la pantalla antes). */
    fun startCall() {
        if (_call.value.active) return
        if (!speech.isAvailable()) {
            toast("Este móvil no tiene reconocimiento de voz disponible.")
            return
        }
        if (_chat.value.listening) speech.release()
        speaker.stop()
        callEmpty = 0
        callRetries = 0
        callEndRequested = false
        callSilenced = false
        callListening = false
        _chat.update { it.copy(listening = false) }
        _call.value = CallUi(active = true, status = "…")
        // Cada cambio de la lectura (empieza, termina, se interrumpe) decide si toca escuchar.
        callWatch = viewModelScope.launch { speaker.state.collect { callTick() } }
    }

    /** Cuelga. message: la nota que queda en el chat (null = ninguna). */
    fun hangUpCall(message: String? = CALL_ENDED) {
        if (!_call.value.active) return
        callWatch?.cancel()
        callWatch = null
        cancelCallListen()
        callEndRequested = false
        callSilenced = false
        _call.value = CallUi()
        speaker.stop()
        if (message != null) addItem(ChatItem.Note(nextKey(), message))
    }

    /** «Interrumpir»: calla a Lemo y vuelve a escuchar. */
    fun interruptCall() {
        if (!_call.value.active) return
        if (_chat.value.busy) callSilenced = true
        speaker.stop()
    }

    /** Decide qué toca en la llamada: hablar, esperar a Lemo o a un permiso, o escuchar. */
    private fun callTick() {
        if (!_call.value.active) return
        val chat = _chat.value
        val reading = speaker.state.value
        val speaking = reading.speaking || reading.queued > 0
        val sid = chat.sessionId
        val waitingUser = sid != null && (
            _approvals.value.values.any { it.sessionId == sid } || _secureForms.value.values.any { it.sessionId == sid }
        )
        val thinking = chat.busy || chat.sending
        // Lemo empieza a hablar o pide permiso: se deja de escuchar (no debe oírse a sí mismo).
        if (callListening && (speaking || waitingUser || thinking)) cancelCallListen()
        if (!speaking && !thinking && callEndRequested) {
            hangUpCall(CALL_ENDED_BY_LEMO)
            return
        }
        if (!speaking && !thinking && !waitingUser && !callListening) listenForCall()
        val status = when {
            speaking -> "Hablando…"
            waitingUser -> "Esperando tu respuesta…"
            thinking -> "Pensando…"
            callListening -> "Te escucho…"
            else -> "…"
        }
        _call.update { it.copy(status = status, speaking = speaking, heard = if (callListening) it.heard else "") }
    }

    private fun listenForCall() {
        val id = ++callListenId
        callListening = true
        _call.update { it.copy(heard = "") }
        speech.start(
            SpeechInput.Callbacks(
                onPartial = { text -> if (id == callListenId) _call.update { it.copy(heard = text) } },
                onResult = { text ->
                    if (id == callListenId && callListening) {
                        callListening = false
                        onCallHeard(text)
                    }
                },
                // Terminó sin resultado ni error: como si no se hubiera oído nada.
                onEnd = {
                    if (id == callListenId && callListening) {
                        callListening = false
                        onCallSilence()
                    }
                },
                onError = { message, code ->
                    if (id == callListenId && callListening) {
                        callListening = false
                        onCallListenError(message, code)
                    }
                },
            ),
        )
    }

    private fun cancelCallListen() {
        callListenId++
        if (callListening) {
            callListening = false
            speech.release()
        }
    }

    private fun onCallHeard(text: String) {
        if (!_call.value.active) return
        callRetries = 0
        if (text.isBlank()) {
            onCallSilence()
            return
        }
        callEmpty = 0
        callSilenced = false
        _call.update { it.copy(heard = "") }
        submit(text.trim(), emptyList(), voiceCall = true)
        callTick()
    }

    private fun onCallSilence() {
        if (!_call.value.active) return
        callRetries = 0
        if (++callEmpty >= CALL_MAX_EMPTY) {
            hangUpCall(CALL_INACTIVE)
            return
        }
        callTick()
    }

    private fun onCallListenError(message: String, code: Int) {
        if (!_call.value.active) return
        android.util.Log.w("LemoCall", "Error del reconocedor de voz: $code")
        when (code) {
            SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> onCallSilence()
            SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> hangUpCall(message)
            // Reconocedor ocupado o cerrándose, servicio desconectado, red…: se reintenta en un momento.
            else -> {
                if (++callRetries > CALL_MAX_RETRIES) {
                    hangUpCall(message)
                    return
                }
                val id = callListenId
                viewModelScope.launch {
                    delay(CALL_RETRY_MS * callRetries)
                    if (id == callListenId) callTick()
                }
            }
        }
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

    /** Petición de ayuda desde un aviso: abre su conversación y, encima, la pantalla del portátil. */
    fun openRemoteFromNotification(sessionId: String) {
        if (repo.config.value == null) return
        if (sessionId.isNotEmpty() && !(_screen.value == Screen.Chat && _chat.value.sessionId == sessionId)) {
            if (_screen.value == Screen.Remote) remote.setVisible(false)
            openChat(sessionId)
        }
        openRemoteScreen(sessionId.ifEmpty { null })
    }

    /** Abre una conversación desde una tarea (p. ej. «Ver conversación» en el detalle). */
    fun openSessionFromTask(sessionId: String) {
        if (sessionId.isEmpty() || repo.config.value == null) return
        openChat(sessionId)
    }

    // ---------- Tareas programadas ----------

    /** Abre la lista de tareas (desde Conversaciones). */
    fun openTasks() {
        if (repo.config.value == null) return
        _screen.value = Screen.Tasks
        refreshTasks()
    }

    /** Un aviso de tarea pide abrir su detalle (toque en la notificación). */
    fun openTaskFromNotification(taskId: String) {
        if (taskId.isEmpty() || repo.config.value == null) return
        openTaskDetail(taskId)
    }

    /**
     * Atrás en las pantallas de tareas: detalle → lista; lista → conversaciones. (El chat sigue con
     * backToSessions().)
     */
    // ---------- Pantalla del portátil (control remoto) ----------

    /** Control remoto ligero de la pantalla del portátil (iniciar sesión, captchas…). */
    val remote = RemoteControl(viewModelScope, repo) { toast(it) }
    private var remoteReturn: Screen = Screen.Sessions

    /** Abre la pantalla del portátil. `sessionId`: la conversación que pide ayuda, para «Ya terminé». */
    fun openRemoteScreen(sessionId: String? = null) {
        if (repo.config.value == null) return
        if (_screen.value != Screen.Remote) remoteReturn = _screen.value
        remote.reset(sessionId ?: _chat.value.sessionId)
        _screen.value = Screen.Remote
    }

    fun closeRemoteScreen() {
        remote.setVisible(false)
        _screen.value = if (remoteReturn == Screen.Remote) Screen.Sessions else remoteReturn
    }

    fun goBack() {
        when (_screen.value) {
            Screen.Remote -> closeRemoteScreen()
            Screen.TaskDetail -> {
                closeTaskDetail()
                _screen.value = Screen.Tasks
            }
            Screen.Tasks -> _screen.value = Screen.Sessions
            else -> Unit
        }
    }

    /** Recarga la lista de tareas (pantalla Tasks). */
    fun refreshTasks() {
        if (repo.config.value == null) return
        _tasks.update { it.copy(loading = true) }
        viewModelScope.launch {
            try {
                applyTasks(repo.listTasks())
            } catch (e: LemoException) {
                // Si ya hay lista, el fallo se avisa sin borrarla; si no, la pantalla muestra el error.
                if (_tasks.value.items.isNotEmpty()) toast(e.message)
                _tasks.update { it.copy(loading = false, loaded = true, error = e.message) }
            }
        }
    }

    /** Pausa (enabled = false) o activa una tarea. Se ve al momento y se revierte si falla. */
    fun setTaskEnabled(id: String, enabled: Boolean) {
        val previous = _tasks.value.items.find { it.id == id } ?: return
        if (id in _tasks.value.busyIds) return
        replaceTask(previous.copy(enabled = enabled))
        setBusy(id, true)
        viewModelScope.launch {
            try {
                replaceTask(repo.setTaskEnabled(id, enabled))
            } catch (e: LemoException) {
                replaceTask(previous)
                toast(e.message)
            } finally {
                setBusy(id, false)
            }
        }
    }

    /** Ejecuta la tarea ya, sin cambiar su horario. El resultado queda en su conversación. */
    fun runTaskNow(id: String) {
        if (id in _tasks.value.busyIds) return
        val title = taskTitle(id)
        setBusy(id, true)
        viewModelScope.launch {
            try {
                repo.runTask(id)
                toast("Ejecutando «$title»…")
            } catch (e: LemoException) {
                toast(e.message)
            } finally {
                setBusy(id, false)
            }
            refreshTasksIfShown()
        }
    }

    /** Borra la tarea (su conversación se conserva). Si estaba abierta, vuelve a la lista. */
    fun deleteTask(id: String) {
        if (id in _tasks.value.busyIds) return
        val title = taskTitle(id)
        setBusy(id, true)
        viewModelScope.launch {
            try {
                repo.deleteTask(id)
                _tasks.update { st -> st.copy(items = st.items.filterNot { it.id == id }) }
                if (_taskDetail.value.taskId == id) {
                    closeTaskDetail()
                    if (_screen.value == Screen.TaskDetail) _screen.value = Screen.Tasks
                }
                toast("«$title» borrada. Su conversación se conserva.")
            } catch (e: LemoException) {
                toast(e.message)
                // 404: ya no existía (se borró en otro sitio): la lista se pone al día.
                if (e.status == 404) refreshTasksIfShown()
            } finally {
                setBusy(id, false)
            }
        }
    }

    /** Abre el detalle de una tarea (su historial se carga enseguida). */
    fun openTaskDetail(id: String) {
        if (id.isEmpty() || repo.config.value == null) return
        _taskDetail.value = TaskDetailUi(
            taskId = id,
            task = _tasks.value.items.find { it.id == id },
            loading = true,
        )
        _screen.value = Screen.TaskDetail
        refreshTaskDetail()
    }

    /** Recarga la tarea abierta (estado y ejecuciones). */
    fun refreshTaskDetail() {
        if (_taskDetail.value.taskId.isEmpty()) return
        viewModelScope.launch { loadTaskDetail() }
    }

    /** Muestra u oculta la tarjeta de una ejecución (la misma ejecución vuelve a cerrarse). */
    fun toggleRun(runId: String) {
        _taskDetail.update { it.copy(expandedRunId = if (it.expandedRunId == runId) null else runId) }
    }

    /**
     * Captura de una ejecución ya decodificada. Null si falla (la pantalla puede mostrar un hueco).
     * La decodificación va en Dispatchers.Default, no en el hilo principal.
     */
    suspend fun loadShot(taskId: String, runId: String, n: Int): ImageBitmap? {
        val bytes = try {
            repo.taskShot(taskId, runId, n)
        } catch (e: LemoException) {
            return null
        }
        return withContext(Dispatchers.Default) {
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
        }
    }

    /** Carga la lista (para el estado de la tarea) y el historial del detalle abierto. */
    private suspend fun loadTaskDetail() {
        val id = _taskDetail.value.taskId
        if (id.isEmpty()) return
        _taskDetail.update { it.copy(loading = true) }
        try {
            applyTasks(repo.listTasks())
            if (_taskDetail.value.taskId != id) return
            val runs = repo.taskRuns(id)
            if (_taskDetail.value.taskId != id) return
            _taskDetail.update { it.copy(runs = runs, loading = false, loaded = true, error = null) }
        } catch (e: LemoException) {
            if (_taskDetail.value.taskId != id) return
            // Con historial ya visible, un fallo del refresco solo se avisa.
            if (_taskDetail.value.loaded) toast(e.message)
            _taskDetail.update { it.copy(loading = false, loaded = true, error = if (it.loaded) it.error else e.message) }
        }
        ensureDetailPolling()
    }

    /** Sondeo cada 5 s mientras alguna ejecución de la tarea abierta esté en curso. */
    private fun ensureDetailPolling() {
        if (detailPollJob?.isActive == true || !detailHasRunning()) return
        detailPollJob = viewModelScope.launch {
            while (detailHasRunning() && _screen.value == Screen.TaskDetail) {
                delay(DETAIL_POLL_MS)
                loadTaskDetail()
            }
        }
    }

    private fun detailHasRunning(): Boolean {
        val d = _taskDetail.value
        return d.task?.running == true || d.runs.any { it.status == "running" }
    }

    /** Un cambio de tareas (tasks_changed) refresca la pantalla abierta, agrupado 500 ms. */
    private fun onTasksChanged() {
        tasksChangedJob?.cancel()
        tasksChangedJob = viewModelScope.launch {
            delay(TASKS_DEBOUNCE_MS)
            refreshTasksIfShown()
        }
    }

    private fun refreshTasksIfShown() {
        when (_screen.value) {
            Screen.Tasks -> refreshTasks()
            Screen.TaskDetail -> refreshTaskDetail()
            else -> Unit
        }
    }

    /** Aplica una lista recibida del host. Si el detalle abierto ya no existe, vuelve a la lista. */
    private fun applyTasks(response: TasksResponse) {
        val items = response.items.sortedLikeDesktop()
        _tasks.update {
            it.copy(
                items = items,
                timeZone = response.timeZone,
                now = response.now,
                nowMs = repo.hostNow(),
                loading = false,
                loaded = true,
                error = null,
            )
        }
        val detailId = _taskDetail.value.taskId
        if (detailId.isEmpty()) return
        val task = items.find { it.id == detailId }
        if (task == null) {
            if (_screen.value == Screen.TaskDetail) {
                toast("Esa tarea ya no existe.")
                closeTaskDetail()
                _screen.value = Screen.Tasks
            }
        } else {
            _taskDetail.update { it.copy(task = task) }
        }
    }

    /** Sustituye una tarea en la lista (y en el detalle, si es la abierta), manteniendo el orden. */
    private fun replaceTask(task: ScheduledTask) {
        _tasks.update { st ->
            st.copy(items = st.items.map { if (it.id == task.id) task else it }.sortedLikeDesktop())
        }
        _taskDetail.update { if (it.taskId == task.id) it.copy(task = task) else it }
    }

    /** Mismo orden que el escritorio: activas por próxima ejecución; luego las demás, más recientes antes. */
    private fun List<ScheduledTask>.sortedLikeDesktop(): List<ScheduledTask> = sortedWith(
        compareBy<ScheduledTask> { if (it.enabled) it.nextRunAt ?: Long.MAX_VALUE else Long.MAX_VALUE }
            .thenByDescending { it.updatedAt },
    )

    private fun setBusy(id: String, busy: Boolean) {
        _tasks.update { st -> st.copy(busyIds = if (busy) st.busyIds + id else st.busyIds - id) }
    }

    private fun taskTitle(id: String): String =
        (_tasks.value.items.find { it.id == id } ?: _taskDetail.value.task?.takeIf { it.id == id })?.title.orEmpty()

    private fun closeTaskDetail() {
        detailPollJob?.cancel()
        detailPollJob = null
        _taskDetail.value = TaskDetailUi()
    }

    private fun resetTasks() {
        tasksChangedJob?.cancel()
        tasksChangedJob = null
        closeTaskDetail()
        _tasks.value = TasksUi()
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
                it + (event.id to PendingApproval(event.id, live.sessionId, event.summary, System.currentTimeMillis(), event.kind, event.choices))
            }
            is AgentEvent.ApprovalResolved -> _approvals.update { it - event.id }
            is AgentEvent.SecureFormRequest -> _secureForms.update {
                it + (event.form.id to event.form.copy(sessionId = live.sessionId, at = System.currentTimeMillis()))
            }
            is AgentEvent.SecureFormResolved -> _secureForms.update { it - event.id }
            // Los avisos no van al chat (los muestra el sistema).
            is AgentEvent.Notification -> Unit
            AgentEvent.TasksChanged -> onTasksChanged()
            else -> applyToChat(live.sessionId, event)
        }
        // Un permiso pendiente pausa la escucha de la llamada; al resolverse, sigue.
        val e = live.event
        if (e is AgentEvent.ApprovalRequest || e is AgentEvent.ApprovalResolved ||
            e is AgentEvent.SecureFormRequest || e is AgentEvent.SecureFormResolved
        ) {
            callTick()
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
            is AgentEvent.MessageDone -> finishMessage(event.rest ?: event.text)
            is AgentEvent.MessagePart -> finishMessage(event.text, done = false)
            is AgentEvent.RemoteScreen -> showRemoteScreen(sid, event)
            is AgentEvent.ScreenTarget -> changeScreenTarget(event.target, event.label)
            is AgentEvent.FileShared -> addFile(event.file)
            is AgentEvent.ConversationReset -> resetChat(event.reason)
            is AgentEvent.Notice -> addItem(ChatItem.Note(nextKey(), event.text))
            is AgentEvent.InterjectionRead -> markQueued(event.ids, dropped = false)
            is AgentEvent.InterjectionDropped -> markQueued(event.ids, dropped = true)
            is AgentEvent.Error -> {
                streamKey = null
                sendingNew = false
                _chat.update { it.copy(busy = false, status = null, items = it.items + ChatItem.Error(nextKey(), event.message)) }
                if (_call.value.active) speaker.speak(CALL_APOLOGY)
            }
            AgentEvent.EndCall -> if (_call.value.active) callEndRequested = true
            else -> Unit
        }
        callTick()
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

    /** Cierra la burbuja en curso con su texto. done = false: Lemo sigue trabajando (MessagePart). */
    private fun finishMessage(text: String, done: Boolean = true) {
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
        if (done) {
            _chat.update { it.copy(busy = false, status = null) }
            sendingNew = false
        }
        // En una llamada se lee siempre (aunque la lectura esté apagada), salvo tras «Interrumpir».
        if (_call.value.active) {
            if (!callSilenced) speaker.speak(spokenReply(text))
            if (done) callSilenced = false
        } else if (_speakReplies.value) {
            speaker.speak(spokenReply(text))
        }
    }

    /** Lo que está leyendo Lemo en voz alta (para «Saltar» y «Silenciar»). */
    val speaking: StateFlow<SpeakState> get() = speaker.state

    /** Pasa al siguiente mensaje de la lectura. */
    fun skipSpeech() = speaker.skip()

    /** Deja de leer y apaga la lectura de respuestas. */
    fun muteSpeech() = setSpeakReplies(false)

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
        // La llamada sigue (como en el escritorio): lo siguiente que se diga abre otra conversación.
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

    /** Quita la marca «en cola» de esos mensajes (ids = claves de sus burbujas); dropped: no llegó a leerlos. */
    private fun markQueued(ids: List<String>, dropped: Boolean) {
        if (ids.isEmpty()) return
        _chat.update { c ->
            c.copy(items = c.items.map { item ->
                if (item is ChatItem.User && item.queued && item.key.toString() in ids) item.copy(queued = false, dropped = dropped) else item
            })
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
        hangUpCall(null)
        speech.release()
        speaker.shutdown()
        super.onCleared()
    }

    private companion object {
        const val KEY_SPEAK = "speak_replies"

        /** Escuchas seguidas sin voz (unos 5–8 s cada una) antes de colgar por inactividad. */
        const val CALL_MAX_EMPTY = 8

        /** Reintentos seguidos si el reconocedor está ocupado o falla al arrancar. */
        const val CALL_MAX_RETRIES = 4
        const val CALL_RETRY_MS = 500L
        const val CALL_APOLOGY = "Perdona, hubo un problema."
        const val NEW_TITLE = "Nueva conversación"
        const val CALL_ENDED = "Llamada terminada."
        const val CALL_ENDED_BY_LEMO = "Lemo colgó la llamada."
        const val CALL_INACTIVE = "Llamada terminada por inactividad."

        /** Refresco del detalle mientras una ejecución está en curso. */
        const val DETAIL_POLL_MS = 5_000L

        /** Agrupa varios tasks_changed seguidos en un solo refresco. */
        const val TASKS_DEBOUNCE_MS = 500L

        /** Estados en los que Lemo está ocupado (mismo criterio que el escritorio). */
        val BUSY_STATES = setOf("thinking", "talking", "working")

        /** Cada cuánto se comprueba un chat que lleva rato en «Pensando…». */
        const val BUSY_CHECK_MS = 20_000L
    }
}

/** Adjuntos por mensaje y tamaño máximo de cada uno (como ATTACHMENTS_MAX_COUNT y ATTACHMENT_MAX_BYTES del host). */
private const val MAX_ATTACHMENTS = 10
private const val MAX_ATTACHMENT_BYTES = 200L * 1024 * 1024
