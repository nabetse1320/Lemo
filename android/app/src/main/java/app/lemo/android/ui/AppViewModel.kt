package app.lemo.android.ui

import app.lemo.android.data.SessionPager
import android.app.Application
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.SharedPreferences
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import android.webkit.MimeTypeMap
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import app.lemo.android.data.CachedConversation
import app.lemo.android.data.HostConfig
import app.lemo.android.data.LemoRepository
import app.lemo.android.data.LinkState
import app.lemo.android.data.LiveEvent
import app.lemo.android.data.Offline
import app.lemo.android.data.appRepository
import app.lemo.android.data.nextOffline
import app.lemo.android.files.AttachmentFiles
import app.lemo.android.files.FileDownloader
import app.lemo.android.files.SavedFile
import app.lemo.android.net.LemoException
import app.lemo.android.notify.LemoNotifier
import app.lemo.android.protocol.AgentEvent
import app.lemo.android.protocol.ErrandView
import app.lemo.android.LemoApp
import app.lemo.android.service.BackgroundAlerts
import app.lemo.android.protocol.AgentBotsResponse
import app.lemo.android.protocol.Bot
import app.lemo.android.protocol.BotEntry
import app.lemo.android.protocol.MAIN_ID
import app.lemo.android.protocol.NoticeKind
import app.lemo.android.protocol.freeBotColor
import app.lemo.android.protocol.freeBotFace
import app.lemo.android.protocol.Group
import app.lemo.android.protocol.GroupEntry
import app.lemo.android.protocol.Who
import app.lemo.android.protocol.isBotId
import app.lemo.android.protocol.isGroupId
import app.lemo.android.protocol.readSpeaker
import app.lemo.android.protocol.isThread
import app.lemo.android.protocol.withSession
import app.lemo.android.protocol.MAIN_TITLE
import app.lemo.android.protocol.PAIR_CODE_LENGTH
import app.lemo.android.protocol.PairLink
import app.lemo.android.protocol.PendingApproval
import app.lemo.android.protocol.PendingSecureForm
import app.lemo.android.protocol.ScheduledTask
import app.lemo.android.protocol.SessionSummary
import app.lemo.android.protocol.SharedFile
import app.lemo.android.protocol.TasksResponse
import app.lemo.android.protocol.SessionFileEntry
import app.lemo.android.protocol.SessionTurn
import app.lemo.android.protocol.dayOf
import app.lemo.android.protocol.mainDays
import app.lemo.android.protocol.mergeHistory
import app.lemo.android.protocol.pendingFor
import app.lemo.android.protocol.noticeToast
import app.lemo.android.protocol.readNotice
import app.lemo.android.protocol.shownRequest
import app.lemo.android.protocol.trailTo
import app.lemo.android.protocol.splitAttachments
import app.lemo.android.protocol.normalizePairCode
import app.lemo.android.protocol.parseHostAddress
import app.lemo.android.protocol.parsePairLink
import app.lemo.android.share.SharedContent
import app.lemo.android.share.appendShared
import app.lemo.android.voice.SpeakState
import app.lemo.android.voice.Speaker
import app.lemo.android.voice.SpeechInput
import app.lemo.android.voice.bargeInDefault
import app.lemo.android.voice.VoiceGate
import app.lemo.android.voice.CallAudio
import java.text.SimpleDateFormat
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.runningFold
import kotlinx.coroutines.flow.stateIn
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

    /** Vistas previas y visor de imágenes y vídeos compartidos (la app y Lemo flotante). */
    val media = MediaHost(application, repo, viewModelScope)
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

    /** El portátil tiene la conversación principal. Se da por hecho hasta que responde que no (versión anterior). */
    private val _hasMain = MutableStateFlow(knowsMain(pairedHostId))
    val hasMain: StateFlow<Boolean> = _hasMain.asStateFlow()

    private val _bots = MutableStateFlow<List<BotEntry>?>(null)

    /** Los bots, del último con el que se habló al que más tiempo lleva. null: el portátil no los tiene (versión anterior). */
    val bots: StateFlow<List<BotEntry>?> = _bots.asStateFlow()

    private val _botForm = MutableStateFlow<Bot?>(null)

    /** Ficha abierta: la de un bot, o la de uno nuevo (id vacío). */
    val botForm: StateFlow<Bot?> = _botForm.asStateFlow()

    private val _groups = MutableStateFlow<List<GroupEntry>?>(null)

    /** Los grupos, en el mismo orden. null: el portátil no los tiene (versión anterior). */
    val groups: StateFlow<List<GroupEntry>?> = _groups.asStateFlow()

    private val _groupForm = MutableStateFlow<Group?>(null)

    /** Ficha abierta: la de un grupo, o la de uno nuevo (id vacío). */
    val groupForm: StateFlow<Group?> = _groupForm.asStateFlow()

    /** A quién le toca en cada grupo que está contestando. */
    private val speakers = HashMap<String, Who>()

    /** Lo siguiente que se lea en voz alta es lo primero que dice alguien de un grupo: se dice antes su nombre. */
    private var sayName = false

    /** La lista de conversaciones, por páginas. */
    private val pager = SessionPager(repo::listSessions)
    private var refreshJob: Job? = null
    private val _sessions = MutableStateFlow(SessionsUi())
    val sessions: StateFlow<SessionsUi> = _sessions.asStateFlow()

    private val _chat = MutableStateFlow(ChatUi(input = repo.drafts.get(null)))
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

    /** Encargos en marcha en el portátil (la franja de la principal y de los bots). */
    private val _errands = MutableStateFlow<List<ErrandView>>(emptyList())
    val errands: StateFlow<List<ErrandView>> = _errands.asStateFlow()

    private val _speakReplies = MutableStateFlow(prefs.getBoolean(KEY_SPEAK, false))
    val speakReplies: StateFlow<Boolean> = _speakReplies.asStateFlow()

    /** «Avisos con la app cerrada»: true/false, o null si el usuario aún no ha decidido. */
    private val _backgroundAlerts = MutableStateFlow(BackgroundAlerts.preference(application))
    val backgroundAlerts: StateFlow<Boolean?> = _backgroundAlerts.asStateFlow()

    /** Lo que falta en los ajustes del móvil para que lleguen los avisos que se acaban de activar. */
    private val _alertsHelp = MutableStateFlow<AlertsHelp?>(null)
    val alertsHelp: StateFlow<AlertsHelp?> = _alertsHelp.asStateFlow()

    fun closeAlertsHelp() {
        _alertsHelp.value = null
    }

    private val _toasts = MutableSharedFlow<String>(extraBufferCapacity = 8)

    /** Mensajes breves para la barra inferior (errores, avisos). */
    val toasts: SharedFlow<String> = _toasts.asSharedFlow()

    /** Clave de la burbuja de Lemo que se está escribiendo (null si no hay). */
    private var streamKey: Long? = null

    /** Tarjeta de plan de la petición en curso: sus avisos la actualizan en vez de acumularse. */
    private var planKey: Long? = null

    /** Se envió un mensaje en una conversación nueva: el primer evento con id la adopta. */
    private var sendingNew = false
    private var keySeq = 1L

    /** Descargas de archivos por id: se conservan al recargar o volver a abrir la conversación. */
    private val downloads = HashMap<String, DownloadState>()

    /** Tandas de archivos compartidos que aún se están copiando. */
    private var preparingShared = 0

    /** Sin internet o sin respuesta del portátil (para el aviso dentro del chat). */
    val offline: StateFlow<Offline> = repo.link.runningFold(Offline.NONE, ::nextOffline)
        .stateIn(viewModelScope, SharingStarted.Eagerly, Offline.NONE)

    /** Buscador de la lista de conversaciones. */
    val search = SessionSearch(viewModelScope, repo) { pager.state.value.items }
    private var loadJob: Job? = null

    /** Cambia cada vez que la pantalla pasa a otra conversación (para envíos que terminan tarde). */
    private var chatEpoch = 0

    /** Conversación visible cuya última recarga falló: se reintenta cuando vuelva la conexión. */
    private var staleSessionId: String? = null

    /** Adjuntos elegidos y sin enviar de las conversaciones que no están en pantalla (solo en memoria). */
    private val heldAttachments = mutableMapOf<String, List<Attachment>>()

    /** Texto que se está enviando en cada conversación ("" = nueva): no se repone como borrador. */
    private val sendingText = mutableMapOf<String, String>()

    /**
     * Red de seguridad: mientras el chat abierto está en «Pensando…», cada BUSY_CHECK_MS se pregunta
     * al portátil si sigue ocupado. Si ya terminó y no llegó la respuesta, refreshBrain() la recarga.
     */
    private suspend fun watchStuckChat() {
        while (true) {
            delay(BUSY_CHECK_MS)
            // La recarga pudo fallar con el flujo en vivo (no habrá reconexión que la repita).
            reloadIfStale()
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
        if (repo.config.value == null) startPairLink(link)
        // Tras actualizar la app, Android vuelve a entregar el enlace con el que se emparejó: ya está gastado.
        else if (link.code != prefs.getString(KEY_USED_LINK, null)) _pendingLink.value = link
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
                // El código es de un solo uso: ya no sirve para nada, se guarda solo para reconocerlo.
                prefs.edit().putString(KEY_USED_LINK, link.code).apply()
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
        // Sin portátil no hay nada que vigilar: el servicio de avisos se para. Con uno, se arranca si está
        // activado y los avisos no llegan por FCM.
        if (config == null) {
            BackgroundAlerts.stop(getApplication<Application>())
        } else if (_backgroundAlerts.value == true) {
            BackgroundAlerts.start(getApplication<Application>())
        }
        if (config == null || config.hostId != pairedHostId) {
            hangUpCall(null)
            media.close()
        }
        if (config == null) {
            pairedHostId = null
            forgetChatState()
            loadJob?.cancel()
            streamKey = null
            sendingNew = false
            speaker.stop()
            _screen.value = Screen.Pairing
            resetSessions()
            _chat.value = ChatUi()
            _errands.value = emptyList()
            _approvals.value = emptyMap()
            _secureForms.value = emptyMap()
            resetTasks()
        } else if (config.hostId != pairedHostId) {
            // Emparejado con otro portátil (o el primero): se descarta todo lo del anterior.
            pairedHostId = config.hostId
            _hasMain.value = knowsMain(config.hostId)
            forgetChatState()
            loadJob?.cancel()
            streamKey = null
            sendingNew = false
            speaker.stop()
            resetSessions()
            _chat.value = ChatUi()
            _errands.value = emptyList()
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

    /** Los borradores ya los borró el repositorio; aquí va lo que vivía en memoria. */
    private fun forgetChatState() {
        chatEpoch++
        staleSessionId = null
        search.close()
        downloads.clear()
        (heldAttachments.values.flatten() + _chat.value.attachments).forEach(::deleteCopy)
        heldAttachments.clear()
        sendingText.clear()
    }

    // ---------- Lista de conversaciones ----------

    /** La lista guardada sale al momento, haya o no conexión; lo del portátil la sustituye. */
    private fun showSavedSessions() {
        viewModelScope.launch {
            val bots = repo.history.bots()
            if (_bots.value == null) showBots(bots)
            val saved = repo.history.sessions()
            val now = _sessions.value
            if (saved.isEmpty() || (now.loaded && now.error == null)) return@launch
            pager.showSaved(saved)
            _sessions.update { it.copy(pages = pager.state.value, refreshing = false, stale = true) }
        }
    }

    private fun resetSessions() {
        refreshJob?.cancel()
        pager.reset()
        _sessions.value = SessionsUi()
        _bots.value = null
        _botForm.value = null
        _groups.value = null
        _groupForm.value = null
        speakers.clear()
    }

    /** «Tirar para refrescar». */
    fun pullToRefresh() {
        refreshSessions(pulled = true)
        refreshBrain()
    }

    fun refreshAll() {
        refreshSessions()
        refreshBrain()
        refreshTasksIfShown()
    }

    /** Pide otra vez las conversaciones que se ven. `quiet`: es cosa de la app, si falla no se avisa. */
    private fun refreshSessions(pulled: Boolean = false, quiet: Boolean = false) {
        refreshJob?.cancel()
        _sessions.update { it.copy(refreshing = pulled || it.refreshing || (it.pages.items.isEmpty() && (!it.loaded || it.error != null))) }
        refreshJob = viewModelScope.launch {
            try {
                pager.refresh()
                showBots(repo.listBots())
                _sessions.update { it.copy(pages = pager.state.value, refreshing = false, loaded = true, error = null, stale = false) }
                repo.prefetchHistory()
                // ¿Se ha actualizado el portátil?
                if (!_hasMain.value && repo.threadPage(MAIN_ID) != null) setHasMain(true)
            } catch (e: LemoException) {
                // Si ya hay lista, el fallo se avisa sin borrarla; si no, la pantalla muestra el error.
                // Sin conexión ya lo dicen la cabecera y el aviso de la lista.
                if (!quiet && _sessions.value.pages.items.isNotEmpty() && offline.value == Offline.NONE) toast(e.message)
                _sessions.update { it.copy(refreshing = false, loaded = true, error = e.message, stale = true) }
            }
        }
    }

    /** «Ver más»: enseña otras veinte, traídas del portátil. */
    fun showMoreSessions() {
        viewModelScope.launch {
            try {
                pager.more()
            } catch (e: LemoException) {
                toast("No pude traer más conversaciones. ${e.message.orEmpty()}")
            }
        }
    }

    /** Lo que quedó escrito y sin enviar en una conversación. */
    fun draftOf(sessionId: String): String = repo.drafts.get(sessionId).trim()

    suspend fun brainModels(provider: String) = repo.brainModels(provider)

    suspend fun selectBrain(provider: String?, model: String, effort: String) {
        val status = repo.selectBrain(provider, model, effort)
        _sessions.update { it.copy(brain = status) }
        _chat.update { it.copy(subtitle = status.model) }
        toast("IA del portátil actualizada · " + status.model)
    }

    suspend fun setBrainContextLimit(tokens: Long) {
        val status = repo.setBrainContextLimit(tokens)
        _sessions.update { it.copy(brain = status) }
    }

    /** Estado del cerebro: aviso de configuración, permisos pendientes y conversaciones ocupadas. */
    fun refreshBrain() {
        viewModelScope.launch {
            try {
                val status = repo.brainStatus()
                _approvals.value = status.approvals.associateBy { it.id }
                status.secureForms?.let { forms -> _secureForms.value = forms.associateBy { it.id } }
                _errands.value = status.errands.orEmpty() + status.botWork.orEmpty()
                _sessions.update { it.copy(brain = status, working = status.busy.toSet()) }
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
                heldAttachments.remove(id)?.forEach(::deleteCopy)
                pager.remove(id)
                leaveDeleted(id)
            } catch (e: LemoException) {
                toast(e.message)
            }
        }
    }

    /** Desde el propio chat: ya no hay nada que enseñar en él. */
    private fun leaveDeleted(id: String) {
        if (_screen.value == Screen.Chat && _chat.value.sessionId == id) {
            _chat.value.attachments.forEach(::deleteCopy)
            _chat.update { it.copy(attachments = emptyList()) }
            backToSessions()
        } else {
            refreshSessions(quiet = true)
        }
    }

    // ---------- Bots y grupos ----------

    fun botOf(sessionId: String?): Bot? = _bots.value?.find { it.bot.id == sessionId }?.bot

    fun newBot() {
        val bots = _bots.value.orEmpty().map { it.bot }
        _botForm.value = Bot(color = freeBotColor(bots), face = freeBotFace(bots))
    }

    fun editBot(bot: Bot) {
        _botForm.value = bot
    }

    fun closeBotForm() {
        _botForm.value = null
    }

    fun groupOf(sessionId: String?): Group? = _groups.value?.find { it.group.id == sessionId }?.group

    /** A dónde lleva «Atrás». null: a la lista. */
    fun backLabel(sessionId: String?): String = when (sessionId) {
        null -> "Volver a las conversaciones"
        else -> "Volver a ${nameOf(sessionId) ?: "la conversación"}"
    }

    private fun nameOf(sessionId: String?): String? = if (sessionId == MAIN_ID) MAIN_TITLE else botOf(sessionId)?.name ?: groupOf(sessionId)?.name

    fun newGroup() {
        _groupForm.value = Group()
    }

    fun editGroup(group: Group) {
        _groupForm.value = group
    }

    fun closeGroupForm() {
        _groupForm.value = null
    }

    private fun showBots(response: AgentBotsResponse?) {
        _bots.value = response?.items
        _groups.value = response?.groups
        val open = nameOf(_chat.value.sessionId) ?: return
        _chat.update { it.copy(title = open) }
    }

    /** Guarda la ficha. Uno nuevo se abre para empezar a hablar con él. */
    suspend fun saveBot(bot: Bot) {
        val saved = repo.saveBot(bot)
        val session = _bots.value?.find { it.bot.id == saved.id }?.session ?: SessionSummary(saved.id, saved.name, saved.createdAt, saved.createdAt)
        val rest = _bots.value.orEmpty().filterNot { it.bot.id == saved.id }
        showBots(AgentBotsResponse((rest + BotEntry(saved, session.copy(title = saved.name))).sortedByDescending { it.session.updatedAt }, _groups.value))
        if (bot.id.isEmpty()) openChat(saved.id) else refreshSessions(quiet = true)
    }

    suspend fun deleteBot(id: String) {
        repo.deleteBot(id)
        heldAttachments.remove(id)?.forEach(::deleteCopy)
        _bots.update { list -> list?.filterNot { it.bot.id == id } }
        leaveDeleted(id)
    }

    /** Guarda la ficha. Uno nuevo se abre para empezar a hablar en él. */
    suspend fun saveGroup(group: Group) {
        val saved = repo.saveGroup(group)
        val session = _groups.value?.find { it.group.id == saved.id }?.session ?: SessionSummary(saved.id, saved.name, saved.createdAt, saved.createdAt)
        val rest = _groups.value.orEmpty().filterNot { it.group.id == saved.id }
        showBots(AgentBotsResponse(_bots.value.orEmpty(), (rest + GroupEntry(saved, session.copy(title = saved.name))).sortedByDescending { it.session.updatedAt }))
        if (group.id.isEmpty()) openChat(saved.id) else refreshSessions(quiet = true)
    }

    suspend fun deleteGroup(id: String) {
        repo.deleteGroup(id)
        heldAttachments.remove(id)?.forEach(::deleteCopy)
        _groups.update { list -> list?.filterNot { it.group.id == id } }
        leaveDeleted(id)
    }

    // ---------- Conversación ----------

    /** Abre una conversación nueva con `text` en la caja, sin enviarlo ni pisar lo que hubiera escrito. */
    fun startWith(text: String) {
        openChat(null)
        onInputChange(appendShared(_chat.value.input, text))
    }

    /** La conversación de siempre. Con un portátil anterior, una nueva. */
    fun openMain() = openChat(if (_hasMain.value) MAIN_ID else null)

    /** Abre una conversación guardada (sessionId) o una nueva (null). `title`: el que ya se sepa. */
    fun openChat(sessionId: String?, title: String? = null) {
        if (sessionId != null) LemoNotifier.cancelReply(getApplication<Application>(), sessionId)
        // Ya está en memoria (p. ej. al tocar su aviso): no se vacía, solo se pone al día.
        if (sessionId != null && sessionId == _chat.value.sessionId && _chat.value.items.isNotEmpty()) {
            _screen.value = Screen.Chat
            if (!_chat.value.sending) reloadOpenChat()
            refreshBrain()
            return
        }
        if (sessionId == null || sessionId != _chat.value.sessionId) hangUpCall()
        leaveChat()
        loadJob?.cancel()
        streamKey = null
        sendingNew = false
        speaker.stop()
        val summary: SessionSummary? = sessionId?.let { id -> pager.state.value.items.find { it.id == id } }
        val brain = _sessions.value.brain
        _chat.value = newChatUi(sessionId).copy(
            title = (nameOf(sessionId) ?: summary?.title ?: title)?.takeIf { it.isNotBlank() } ?: when (sessionId) {
                null -> NEW_TITLE
                else -> "Conversación"
            },
            subtitle = summary?.model?.takeIf { it.isNotBlank() } ?: brain?.model.orEmpty(),
            loading = sessionId != null,
        )
        _screen.value = Screen.Chat
        if (sessionId != null) loadJob = viewModelScope.launch { loadSession(sessionId) }
        refreshBrain()
    }

    /** La pantalla que se abre de una conversación, con lo que quedó sin enviar en ella. */
    private fun newChatUi(sessionId: String?): ChatUi {
        val key = sessionId.orEmpty()
        val draft = repo.drafts.get(sessionId)
        return ChatUi(
            sessionId = sessionId,
            speaker = speakers[sessionId],
            input = if (draft.trim() == sendingText[key]) "" else draft,
            attachments = heldAttachments[key].orEmpty(),
            preparing = sessionId == null && preparingShared > 0,
        )
    }

    /** Antes de cambiar de conversación: se guarda lo pendiente de la que se deja. */
    private fun leaveChat() {
        media.close()
        chatEpoch++
        staleSessionId = null
        olderJob?.cancel()
        mainFrom = null
        mainChanged = false
        val chat = _chat.value
        // El dictado escribiría en la conversación siguiente.
        if (chat.listening) speech.release()
        val key = chat.sessionId.orEmpty()
        if (chat.attachments.isEmpty()) heldAttachments.remove(key) else heldAttachments[key] = chat.attachments
        repo.drafts.flush()
    }

    /** La conversación está a la vista (la app vuelve a primer plano o se abre Lemo flotante). */
    fun onChatShown(floating: Boolean = false) {
        val id = _chat.value.sessionId ?: return
        if (floating || _screen.value == Screen.Chat) LemoNotifier.cancelReply(getApplication<Application>(), id)
    }

    /** Lemo flotante abre el chat: si la app no tiene ninguna conversación abierta, la principal. */
    fun ensureFloatingChat() {
        if (_screen.value != Screen.Chat && config.value != null) openMain()
    }

    /** «Atrás» en una conversación: a la principal o al bot desde donde se abrió; si no, a la lista. */
    fun leaveOpenChat() {
        val trail = _chat.value.trail
        val back = trail.lastOrNull() ?: return backToSessions()
        if (back == MAIN_ID) openMain() else openChat(back)
        _chat.update { it.copy(trail = trail.dropLast(1)) }
    }

    /** Abre la conversación de un encargo, de una tarea o de un bot desde la principal o desde la de otro bot. */
    fun openLinked(sessionId: String) {
        val trail = trailTo(sessionId, _chat.value.sessionId, _chat.value.trail)
        val title = _errands.value.find { it.chat == sessionId }?.title
        openChat(sessionId, title)
        _chat.update { it.copy(trail = trail) }
    }

    /** Detiene un encargo, o lo que un bot hace para otro, sin salir de quien lo pidió: lo que llevaba hecho llega como aviso. */
    fun stopErrand(errand: ErrandView) {
        viewModelScope.launch {
            try {
                repo.stop(errand.id)
            } catch (e: LemoException) {
                toast(e.message)
            }
        }
    }

    /** Vuelve a la lista. La conversación deja de recibir eventos en pantalla hasta volver a abrirla. */
    fun backToSessions() {
        hangUpCall()
        leaveChat()
        loadJob?.cancel()
        streamKey = null
        sendingNew = false
        speaker.stop()
        _screen.value = Screen.Sessions
        // Queda como «conversación nueva» (Lemo flotante la muestra): con su borrador.
        _chat.value = newChatUi(null)
        refreshSessions()
    }

    private suspend fun loadSession(id: String) {
        // Primero la copia del móvil: se ve al momento, con o sin conexión.
        var shown: Pair<CachedConversation, List<ChatItem>>? = null
        if (_chat.value.sessionId == id && _chat.value.items.isEmpty()) {
            val saved = repo.history.read(id)
            if (_chat.value.sessionId != id) return
            if (saved != null && _chat.value.items.isEmpty()) {
                showConversation(saved)
                shown = saved to _chat.value.items
            }
        }
        try {
            val conversation = repo.loadConversation(id, until = mainFrom)
            if (_chat.value.sessionId != id) return
            staleSessionId = null
            // La burbuja que se estuviera escribiendo se sustituye con todo lo demás.
            streamKey = null
            // Sin cambios no se repinta (se perdería el sitio por el que se iba leyendo).
            if (conversation == shown?.first && _chat.value.items === shown.second) {
                _chat.update { it.copy(loading = false, stale = false) }
            } else {
                showConversation(conversation)
            }
        } catch (e: LemoException) {
            if (id == MAIN_ID && e.status == 404) setHasMain(false)
            if (_chat.value.sessionId != id) return
            if (id == MAIN_ID && e.status == 404) return leaveMissingMain()
            val firstFailure = staleSessionId != id
            // 404: la borraron en otro sitio; reintentar no serviría.
            staleSessionId = id.takeIf { e.status != 404 }
            if (_chat.value.items.any { it is ChatItem.User || it is ChatItem.Lemo }) {
                // Lo que ya se veía se queda; basta un aviso (sin conexión ya está el de la cabecera).
                if (firstFailure && offline.value == Offline.NONE) toast("No pude actualizar la conversación. ${e.message.orEmpty()}")
                _chat.update { it.copy(loading = false, stale = true) }
            } else {
                _chat.update { it.copy(loading = false, items = listOf(ChatItem.Error(nextKey(), e.message ?: ""))) }
            }
        }
    }

    private fun showConversation(conversation: CachedConversation) {
        val detail = conversation.detail
        val loaded = conversation.toItems()
        _chat.update { c ->
            // La última respuesta conserva su clave: al recargar no se anuncia otra vez como nueva.
            val shown = c.items.lastOrNull { it is ChatItem.Lemo } as? ChatItem.Lemo
            val at = loaded.indexOfLast { it is ChatItem.Lemo }
            val latest = loaded.getOrNull(at) as? ChatItem.Lemo
            val same = shown != null && latest != null && shown.text == latest.text
            val history = if (same) loaded.toMutableList().also { it[at] = latest!!.copy(key = shown!!.key) } else loaded
            // Lo que se esté enviando todavía no viene en el historial.
            val pending = if (c.sending) c.items.takeLastWhile { it is ChatItem.User } else emptyList()
            val last = history.lastOrNull { it is ChatItem.User } as? ChatItem.User
            c.copy(
                loading = false,
                stale = false,
                // La copia guardada puede traer un nombre de antes.
                title = nameOf(c.sessionId) ?: detail.title.ifBlank { c.title },
                items = pending.filterNot { (it as ChatItem.User).sameAs(last) }.let { rest ->
                    keepMemories(c.items, if (rest.isEmpty()) history else c.withToday(history) + rest)
                },
                older = conversation.older,
                loadingOlder = false,
                openedWith = if (c.items.none { it is ChatItem.Lemo }) latest?.key else c.openedWith,
            )
        }
    }

    /** El mismo mensaje, ya en el historial: mismo texto y mismos adjuntos (dos envíos sin texto no son el mismo). */
    private fun ChatItem.User.sameAs(saved: ChatItem.User?): Boolean =
        saved != null && text == saved.text && attachments.map { it.name } == saved.attachments.map { it.name }

    /** Vuelve a pedir la conversación cuya recarga falló, con la conexión ya en vivo. */
    private fun reloadIfStale() {
        val id = staleSessionId ?: return
        val chat = _chat.value
        if (chat.sessionId != id || chat.sending || loadJob?.isActive == true || repo.link.value != LinkState.Live) return
        reloadOpenChat()
    }

    // ---------- Conversaciones sin fin: la principal, los bots y los grupos ----------

    private var olderJob: Job? = null

    /** Primer día cargado al subir: al ponerla al día se vuelve a pedir desde ahí. */
    private var mainFrom: String? = null

    /** Cambió en otro equipo mientras Lemo trabajaba aquí: se recarga al terminar. */
    private var mainChanged = false

    private fun knowsMain(hostId: String?): Boolean = hostId == null || prefs.getString(KEY_NO_MAIN, null) != hostId

    private fun setHasMain(value: Boolean) {
        _hasMain.value = value
        prefs.edit().putString(KEY_NO_MAIN, if (value) null else pairedHostId).apply()
    }

    /** El portátil es anterior: lo escrito pasa a una conversación nueva, detrás de la lista. */
    private fun leaveMissingMain() {
        val input = _chat.value.input
        if (input.isNotBlank()) {
            repo.drafts.set(null, appendShared(repo.drafts.get(null), input))
            repo.drafts.set(MAIN_ID, "")
        }
        backToSessions()
    }

    /** Los días anteriores a lo que se ve. */
    fun loadOlderDays() {
        val before = _chat.value.older ?: return
        val thread = _chat.value.sessionId ?: return
        if (_chat.value.loadingOlder) return
        _chat.update { it.copy(loadingOlder = true) }
        olderJob = viewModelScope.launch {
            try {
                val page = repo.threadPage(thread, before)
                val now = _chat.value
                // Mientras tanto se cambió de conversación o se recargó.
                if (now.sessionId != thread || now.older != before) return@launch
                val items = page?.let { threadItems(it.messages, it.files) }.orEmpty()
                (items.firstOrNull() as? ChatItem.Day)?.let { mainFrom = it.day }
                // Un mensaje en cola que pasó de las 4:00 abre el mismo día al final de esta página.
                val last = (items.lastOrNull { it is ChatItem.Day } as? ChatItem.Day)?.day
                _chat.update { c ->
                    val rest = if ((c.items.firstOrNull() as? ChatItem.Day)?.day == last) c.items.drop(1) else c.items
                    c.copy(items = items + rest, older = page?.older)
                }
            } catch (e: LemoException) {
                if (_chat.value.sessionId == thread) toast("No pude traer los días anteriores. ${e.message.orEmpty()}")
            } finally {
                if (_chat.value.sessionId == thread) _chat.update { it.copy(loadingOlder = false) }
            }
        }
    }

    /** Borra los mensajes de un día en todos los equipos. */
    fun deleteDay(day: String) {
        val thread = _chat.value.sessionId ?: return
        viewModelScope.launch {
            try {
                repo.deleteThreadDay(thread, day)
                if (_chat.value.sessionId == thread) reloadOpenChat()
            } catch (e: LemoException) {
                toast(e.message)
            }
        }
    }

    private fun onThreadChanged(thread: String) {
        refreshSavedCopy()
        val chat = _chat.value
        if (chat.sessionId != thread) return
        // Al ponerse al día el PC manda varios cambios seguidos: se pide una vez.
        if (chat.busy || chat.sending) mainChanged = true else reloadOpenChat(MAIN_CHANGED_DELAY_MS)
    }

    /** Antes de un mensaje nuevo en una conversación sin fin: si ha cambiado el día, su línea. */
    private fun ChatUi.withToday(items: List<ChatItem>): List<ChatItem> {
        val today = dayOf(System.currentTimeMillis())
        val last = items.lastOrNull { it is ChatItem.Day } as? ChatItem.Day
        return if (!isThread(sessionId) || last?.day == today) items else items + ChatItem.Day(nextKey(), today)
    }

    private fun threadItems(messages: List<SessionTurn>, files: List<SessionFileEntry>): List<ChatItem> =
        mainDays(messages, files).flatMap { day ->
            listOf(ChatItem.Day(nextKey(), day.day)) + historyItems(day.messages, day.files, thread = true)
        }

    private fun CachedConversation.toItems(): List<ChatItem> =
        if (isThread(detail.id)) threadItems(detail.messages, files)
        else listOf(ChatItem.Note(nextKey(), "Conversación del ${formatDate(detail.createdAt)}")) + historyItems(detail.messages, files)

    private fun historyItems(messages: List<SessionTurn>, shared: List<SessionFileEntry>, thread: Boolean = false): List<ChatItem> = buildList {
        for (entry in mergeHistory(messages, shared)) {
            val notice = readNotice(SessionTurn(entry.role, entry.text, 0L))
            if (entry.role == "user" && notice == null) {
                val (text, sent) = splitAttachments(shownRequest(entry.text))
                val files = sent.map { file ->
                    // El tipo no se guarda: sale de la extensión, para poner su icono.
                    val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.name.substringAfterLast('.', "").lowercase())
                    Attachment(nextKey(), uri = "", name = file.name, mime = mime.orEmpty(), size = file.size)
                }
                add(ChatItem.User(nextKey(), text, files))
            } else {
                val (who, text) = if (thread) readSpeaker(entry.text) else null to entry.text
                add(ChatItem.Lemo(nextKey(), text, streaming = false, files = entry.files.map(::fileItem), notice = notice, who = who))
            }
        }
    }

    private fun fileItem(file: SharedFile) = FileItem(file.id, file, downloads[file.id] ?: DownloadState.Idle)

    fun onInputChange(value: String) {
        _chat.update { it.copy(input = value) }
        saveDraft()
    }

    private fun saveDraft() {
        val chat = _chat.value
        repo.drafts.set(chat.sessionId, chat.input)
    }

    /** Una conversación nueva recibe su id: lo escrito mientras tanto pasa a ser su borrador. */
    private fun adoptDraft(sessionId: String) {
        val input = _chat.value.input
        if (input.isBlank()) return
        repo.drafts.set(sessionId, input)
        repo.drafts.removeIfSent(null, input)
    }

    /** Añade archivos elegidos (galería, archivos, cámara) al próximo mensaje. */
    fun addAttachments(uris: List<Uri>) {
        if (uris.isEmpty()) return
        viewModelScope.launch {
            val found = describeAttachments(uris, copy = false)
            _chat.update { c -> c.copy(attachments = withAttachments(c.attachments, found)) }
        }
    }

    fun removeAttachment(key: Long) {
        _chat.value.attachments.find { it.key == key }?.let(::deleteCopy)
        _chat.update { c -> c.copy(attachments = c.attachments.filterNot { it.key == key }) }
    }

    /** Lee los datos de cada archivo y avisa de los que no se pueden enviar. */
    private suspend fun describeAttachments(uris: List<Uri>, copy: Boolean): List<Attachment> {
        val app = getApplication<Application>()
        val found = withContext(Dispatchers.IO) {
            uris.mapNotNull { AttachmentFiles.describe(app, it, MAX_ATTACHMENT_BYTES, copy) }
        }
        val tooBig = found.filter { it.size > MAX_ATTACHMENT_BYTES }
        if (tooBig.isNotEmpty()) toast("${tooBig.first().name} pesa más de 200 MB.")
        if (found.size < uris.size) toast("No pude abrir algún archivo.")
        return found.filter { it.size <= MAX_ATTACHMENT_BYTES }.map { it.copy(key = nextKey()) }
    }

    private fun withAttachments(current: List<Attachment>, added: List<Attachment>): List<Attachment> {
        val all = current + added
        if (all.size > MAX_ATTACHMENTS) {
            toast("Puedes adjuntar como mucho $MAX_ATTACHMENTS archivos por mensaje.")
            all.drop(MAX_ATTACHMENTS).forEach(::deleteCopy)
        }
        return all.take(MAX_ATTACHMENTS)
    }

    private fun deleteCopy(attachment: Attachment) = AttachmentFiles.delete(getApplication<Application>(), attachment)

    // ---------- Compartir con Lemo ----------

    /**
     * Lo que llega por «Compartir»: abre una conversación nueva con el texto en la caja (detrás del
     * borrador que hubiera) y los archivos adjuntos. No se envía nada: eso lo decide el usuario.
     */
    fun receiveShared(content: SharedContent) {
        if (repo.config.value == null) {
            toast("Primero empareja Lemo con tu portátil.")
            return
        }
        if (content.rejected > 0) toast("No acepté algún archivo compartido por esa app.")
        if (content.isEmpty) return
        if (_screen.value == Screen.Remote) remote.setVisible(false)
        openChat(null)
        if (content.text.isNotEmpty()) onInputChange(appendShared(_chat.value.input, content.text))
        if (content.uris.isNotEmpty()) addShared(content.uris)
    }

    private fun addShared(uris: List<String>) {
        preparingShared++
        _chat.update { it.copy(preparing = true) }
        viewModelScope.launch {
            var found: List<Attachment> = emptyList()
            try {
                if (uris.size > MAX_ATTACHMENTS) toast("Puedes adjuntar como mucho $MAX_ATTACHMENTS archivos por mensaje.")
                found = describeAttachments(uris.take(MAX_ATTACHMENTS).map(Uri::parse), copy = true)
            } finally {
                preparingShared--
            }
            // Van a la conversación nueva, aunque entretanto se haya abierto otra.
            if (repo.config.value == null) {
                found.forEach(::deleteCopy)
            } else if (_chat.value.sessionId == null) {
                _chat.update { c -> c.copy(attachments = withAttachments(c.attachments, found), preparing = preparingShared > 0) }
            } else if (found.isNotEmpty()) {
                heldAttachments[""] = withAttachments(heldAttachments[""].orEmpty(), found)
            }
        }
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
        // Faltan archivos por adjuntar (lo dicho en una llamada no lleva adjuntos).
        if (current.preparing && !voiceCall) return
        val sid = current.sessionId
        // Con Lemo trabajando se puede escribir igual: el mensaje va en cola y lo lee en su siguiente
        // paso. En una conversación nueva aún sin id no hay dónde encolarlo.
        val queue = current.busy
        if (queue && sid == null) return
        if (!queue) {
            speaker.stop()
            streamKey = null
            planKey = null
        }
        if (sid == null) sendingNew = true
        val userKey = nextKey()
        val draftKey = sid.orEmpty()
        val epoch = chatEpoch
        // El borrador no se borra hasta que el portátil confirme: si la app muere antes, se conserva.
        if (!voiceCall) {
            sendingText[draftKey] = text
            heldAttachments.remove(draftKey)
        }
        // ¿Sigue en pantalla la conversación desde la que se envió?
        fun stillThere() = epoch == chatEpoch || (sid != null && _chat.value.sessionId == sid)
        _chat.update {
            it.copy(
                input = if (voiceCall) it.input else "",
                busy = true,
                status = if (queue) it.status else null,
                sending = true,
                attachments = if (voiceCall) it.attachments else emptyList(),
                items = it.withToday(it.items) + ChatItem.User(userKey, text, files, queued = queue),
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
                files.forEach(::deleteCopy)
                if (!voiceCall) {
                    sendingText.remove(draftKey)
                    repo.drafts.removeIfSent(sid, text)
                }
                // Si ya se cambió de conversación, la pantalla actual no se toca.
                if (!stillThere()) return@launch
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
                if (sid == null) adoptDraft(returned.sessionId)
            } catch (e: LemoException) {
                if (!voiceCall) sendingText.remove(draftKey)
                if (!stillThere()) {
                    // El texto sigue en su borrador; los adjuntos, en memoria.
                    if (!voiceCall) {
                        if (files.isNotEmpty()) heldAttachments.getOrPut(draftKey) { files }
                        // Otra «conversación nueva» abierta mientras tanto: vuelve a su caja.
                        if (_chat.value.sessionId == sid) {
                            _chat.update { c -> c.copy(input = restoreInput(c.input, text), attachments = c.attachments.ifEmpty { files }) }
                            saveDraft()
                        }
                    }
                    toast(e.message)
                    return@launch
                }
                sendingNew = false
                if (voiceCall && queue && e.status == 409 && e.code == "busy") {
                    // Un portátil anterior no admite mensajes mientras trabaja: se envía cuando termine.
                    calls.rejected(text)
                    _chat.update { c -> c.copy(sending = false, busy = true, items = c.items.filterNot { it.key == userKey }) }
                    calls.tick()
                } else if (voiceCall) {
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
                    calls.tick()
                } else if (e.status == 409 && e.code == "busy") {
                    // Ya está respondiendo: no se pierde el texto.
                    toast(e.message)
                    _chat.update { c -> c.copy(sending = false, busy = true, input = restoreInput(c.input, text), attachments = c.attachments.ifEmpty { files }, items = c.items.filterNot { it.key == userKey }) }
                    saveDraft()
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
                    saveDraft()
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
            planKey = null
            sendingNew = false
            _chat.update { it.copy(busy = false, status = null) }
        }
    }

    fun respondApproval(id: String, allow: Boolean, choice: Int? = null) {
        val previous = _approvals.value[id]
        _approvals.update { it - id }
        calls.tick()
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
        setDownload(fileId, DownloadState.Running(0f))
        viewModelScope.launch {
            try {
                val saved = repo.download(file) { progress ->
                    setDownload(fileId, DownloadState.Running(progress))
                }
                setDownload(fileId, DownloadState.Saved(saved))
            } catch (e: LemoException) {
                val gone = e.status == 404 && e.code == "not_found"
                val message = if (gone) "Ese archivo ya no está en el portátil." else e.message ?: "No se pudo descargar."
                setDownload(fileId, DownloadState.Failed(message))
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

    private fun setDownload(fileId: String, state: DownloadState) {
        downloads[fileId] = state
        _chat.update { c ->
            c.copy(items = c.items.map { item ->
                if (item is ChatItem.Lemo && item.files.any { it.id == fileId }) {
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
        if (calls.active) return
        if (!speech.isAvailable()) {
            toast("Este móvil no tiene reconocimiento de voz disponible.")
            return
        }
        val base = _chat.value.input.trimEnd().let { if (it.isEmpty()) "" else "$it " }
        _chat.update { it.copy(listening = true) }
        speech.start(
            SpeechInput.Callbacks(
                onPartial = { text -> onInputChange(base + text) },
                onResult = { text -> onInputChange(base + text) },
                onEnd = { _chat.update { it.copy(listening = false) } },
                onError = { message, _ -> toast(message) },
            ),
        )
    }

    fun stopDictation() {
        speech.stop()
    }

    // ---------- Llamada de voz ----------
    // La lógica está en CallController.kt; aquí se conecta con el reconocedor, la voz y el chat.

    private val callAudio by lazy {
        CallAudio(getApplication<Application>()) { hangUpCall("Llamada terminada: el móvil necesitaba el audio.") }
    }

    private val calls by lazy {
        CallController(
            host = object : CallHost {
                override val chat: ChatUi get() = _chat.value
                override fun waitingUser(): Boolean {
                    val sid = _chat.value.sessionId ?: return false
                    // También se contesta a los encargos y a los bots que trabajan para esta conversación.
                    return pendingFor(_approvals.value.values, sid, _errands.value) { it.sessionId }.isNotEmpty() ||
                        pendingFor(_secureForms.value.values, sid, _errands.value) { it.sessionId }.isNotEmpty()
                }
                override fun send(text: String) = submit(text, emptyList(), voiceCall = true)
                override fun note(text: String) = addItem(ChatItem.Note(nextKey(), text))
            },
            ears = object : CallEars {
                override fun listen(onPartial: (String) -> Unit, onResult: (String) -> Unit, onSilence: () -> Unit, onError: (String, Int) -> Unit) {
                    speech.start(
                        SpeechInput.Callbacks(
                            onPartial = onPartial,
                            onResult = onResult,
                            // Terminó sin resultado ni error: como si no se hubiera oído nada.
                            onEnd = onSilence,
                            onError = { message, code ->
                                android.util.Log.w("LemoCall", "Error del reconocedor de voz: $code")
                                onError(message, code)
                            },
                        ),
                    )
                }
                override fun release() = speech.release()
            },
            mouth = object : CallMouth {
                override val speaking: Boolean get() = speaker.state.value.let { it.speaking || it.queued > 0 }
                override fun speak(text: String) = speaker.speak(text)
                override fun stop(): List<String> = speaker.stop()
            },
            gate = VoiceGate(application),
            later = { ms, block ->
                val job = viewModelScope.launch {
                    delay(ms)
                    block()
                }
                val cancel: () -> Unit = { job.cancel() }
                cancel
            },
            bargeInWanted = {
                val saved = if (prefs.contains(KEY_VOICE_INTERRUPT)) prefs.getBoolean(KEY_VOICE_INTERRUPT, false) else null
                // Se consulta a menudo: los auriculares solo se miran si de ellos depende.
                bargeInDefault(saved, callAudio.echoCanceler, saved == null && !callAudio.echoCanceler && callAudio.headset())
            },
            onEnd = {
                callWatch?.cancel()
                callWatch = null
                callAudio.release()
            },
        )
    }
    val call: StateFlow<CallUi> get() = calls.ui
    private var callWatch: Job? = null

    /** Empieza la llamada (el permiso del micrófono lo pide la pantalla antes). */
    fun startCall() {
        if (calls.active) return
        if (!speech.isAvailable()) {
            toast("Este móvil no tiene reconocimiento de voz disponible.")
            return
        }
        if (_chat.value.listening) speech.release()
        _chat.update { it.copy(listening = false) }
        callAudio.take()
        // Cada cambio de la lectura (empieza, termina, se interrumpe) decide si toca escuchar.
        callWatch = viewModelScope.launch {
            speaker.state.collect { calls.tick() }
        }
        calls.start()
    }

    /** Cuelga. message: la nota que queda en el chat (null = ninguna). */
    fun hangUpCall(message: String? = CallController.CALL_ENDED) {
        if (calls.active) calls.hangUp(message)
    }

    /** «Interrumpir»: calla a Lemo y vuelve a escuchar. */
    fun interruptCall() = calls.interrupt()

    /** Recordar si se le puede cortar hablando. */
    fun setVoiceInterrupt(on: Boolean) {
        prefs.edit().putBoolean(KEY_VOICE_INTERRUPT, on).apply()
        calls.voiceInterruptChanged()
    }

    fun setSpeakReplies(on: Boolean) {
        prefs.edit().putBoolean(KEY_SPEAK, on).apply()
        _speakReplies.value = on
        if (!on) speaker.stop()
    }

    /** Activa o desactiva los avisos con la app cerrada (por FCM o, si no se puede, con el servicio). */
    fun setBackgroundAlerts(on: Boolean) {
        val app = getApplication<LemoApp>()
        BackgroundAlerts.save(app, on)
        _backgroundAlerts.value = on
        viewModelScope.launch {
            app.alertsRoute.sync()
            val config = repo.config.value
            if (!on || config == null || _backgroundAlerts.value != true) return@launch
            _alertsHelp.value = when {
                config.pushReady -> AlertsHelp.Autostart.takeIf { BackgroundAlerts.needsAutostart() }
                else -> AlertsHelp.Battery.takeIf { !BackgroundAlerts.batteryUnrestricted(app) }
            }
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
            // Con la app cerrada los muestra el sistema. Abierta, se ven en su conversación.
            is AgentEvent.Notification -> {
                val seen = _screen.value == Screen.Chat && _chat.value.sessionId == live.sessionId
                if ((isThread(live.sessionId) || event.title.startsWith(NoticeKind.MESSAGE.icon)) && repo.isForeground && !seen) toast(noticeToast(event.title))
            }
            is AgentEvent.Errands -> _errands.value = event.list
            AgentEvent.TasksChanged -> onTasksChanged()
            AgentEvent.MainChanged -> onThreadChanged(live.sessionId.ifEmpty { MAIN_ID })
            AgentEvent.BotsChanged -> refreshSavedCopy(BOTS_CHANGED_DELAY_MS)
            is AgentEvent.SpeakerTurn -> {
                speakers[live.sessionId] = event.who
                applyToChat(live.sessionId, event)
            }
            is AgentEvent.State -> {
                if (event.state !in BUSY_STATES) speakers.remove(live.sessionId)
                _sessions.update { it.copy(working = if (event.state in BUSY_STATES) it.working + live.sessionId else it.working - live.sessionId) }
                applyToChat(live.sessionId, event)
            }
            else -> applyToChat(live.sessionId, event)
        }
        // Un permiso pendiente pausa la escucha de la llamada; al resolverse, sigue.
        val e = live.event
        if (e is AgentEvent.ApprovalRequest || e is AgentEvent.ApprovalResolved ||
            e is AgentEvent.SecureFormRequest || e is AgentEvent.SecureFormResolved
        ) {
            calls.tick()
        }
    }

    private fun onSessionUpdated(session: SessionSummary) {
        when {
            isBotId(session.id) -> _bots.update { it?.withSession(session) }
            isGroupId(session.id) -> _groups.update { it?.withSession(session) }
            else -> pager.put(session)
        }
        // La copia guardada aún no sabe de este cambio: se pide otra vez.
        refreshSavedCopy()
        if (_chat.value.sessionId == session.id && session.title.isNotBlank()) {
            _chat.update { it.copy(title = session.title) }
        }
    }

    private var savedCopyJob: Job? = null

    /** Tras cambios en las conversaciones (agrupados): guarda la lista y descarga lo que falte. */
    private fun refreshSavedCopy(wait: Long = SAVED_COPY_DELAY_MS) {
        if (!repo.isForeground) return
        savedCopyJob?.cancel()
        savedCopyJob = viewModelScope.launch {
            delay(wait)
            refreshSessions(quiet = true)
        }
    }

    private fun reloadOpenChat(wait: Long = 0L) {
        val id = _chat.value.sessionId ?: return
        // streamKey se suelta solo si la recarga sale bien: si falla, la burbuja en curso sigue.
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            delay(wait)
            loadSession(id)
        }
    }

    /** Aplica un evento de conversación a la pantalla, si es la que está abierta. */
    private fun applyToChat(sid: String, event: AgentEvent) {
        val open = _chat.value.sessionId
        if (open == null) {
            // Conversación nueva: el primer evento con id la adopta.
            if (!sendingNew || sid.isEmpty()) return
            _chat.update { it.copy(sessionId = sid) }
            adoptDraft(sid)
        } else if (sid != open) {
            return
        }

        when (event) {
            is AgentEvent.State -> {
                val busy = event.state in BUSY_STATES
                _chat.update { it.copy(busy = busy, status = if (busy) it.status else null, speaker = if (busy) it.speaker else null) }
            }
            is AgentEvent.SpeakerTurn -> {
                sayName = true
                _chat.update { it.copy(speaker = event.who, status = null) }
            }
            is AgentEvent.TextDelta -> appendDelta(event.text)
            is AgentEvent.Progress -> _chat.update { it.copy(status = event.text) }
            is AgentEvent.Action -> _chat.update { it.copy(status = "⚙ ${event.label}") }
            is AgentEvent.MessageDone -> {
                // Se abrió a mitad de un turno y no se sabe de quién es: lo dice el historial.
                val unknown = event.more && _chat.value.speaker == null
                finishMessage(event.rest ?: event.text, done = !event.more)
                if (unknown) reloadOpenChat()
            }
            is AgentEvent.MessagePart -> finishMessage(event.text, done = false)
            is AgentEvent.RemoteScreen -> showRemoteScreen(sid, event)
            is AgentEvent.ScreenTarget -> changeScreenTarget(event.target, event.label)
            is AgentEvent.FileShared -> addFile(event.file)
            is AgentEvent.ConversationReset -> resetChat(event.reason)
            is AgentEvent.Notice -> showNotice(event.text)
            is AgentEvent.BotMessage -> showBotMessage(SessionTurn(event.role, event.text, 0L))
            is AgentEvent.MemoriesSaved -> if (event.items.isNotEmpty()) addItem(ChatItem.Memories(nextKey(), event.items))
            is AgentEvent.InterjectionRead -> markQueued(event.ids, dropped = false)
            is AgentEvent.InterjectionDropped -> markQueued(event.ids, dropped = true)
            is AgentEvent.Error -> {
                planKey = null
                streamKey = null
                sendingNew = false
                _chat.update { it.copy(busy = false, status = null, items = it.items + ChatItem.Error(nextKey(), event.message)) }
                calls.say(CALL_APOLOGY)
            }
            AgentEvent.EndCall -> calls.requestEnd()
            else -> Unit
        }
        if (mainChanged && !_chat.value.busy && !_chat.value.sending) {
            mainChanged = false
            reloadOpenChat()
        }
        calls.tick()
    }

    private fun showBotMessage(turn: SessionTurn) {
        val notice = readNotice(turn) ?: return
        val item = ChatItem.Lemo(nextKey(), turn.text, streaming = false, files = emptyList(), notice = notice)
        // Lo que recibe empieza un turno, como un mensaje del usuario.
        _chat.update { c -> c.copy(items = (if (turn.role == "user") c.withToday(c.items) else c.items) + item) }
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
        addItem(ChatItem.Lemo(key, "", streaming = true, files = emptyList(), who = _chat.value.speaker))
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
            addItem(ChatItem.Lemo(nextKey(), text, streaming = false, files = emptyList(), who = _chat.value.speaker))
        }
        val spoken = spokenReply(text).let { said ->
            val name = _chat.value.speaker?.name.takeIf { sayName && said.isNotBlank() }
            if (name != null) sayName = false
            if (name == null) said else "$name: $said"
        }
        if (done) {
            planKey = null
            _chat.update { it.copy(busy = false, status = null, speaker = null) }
            sendingNew = false
        }
        // En una llamada se lee siempre (aunque la lectura esté apagada), salvo tras «Interrumpir».
        if (calls.active) {
            calls.reply(spoken, done)
        } else if (_speakReplies.value) {
            speaker.speak(spoken)
        }
    }

    /** Lo que está leyendo Lemo en voz alta (para «Saltar» y «Silenciar»). */
    val speaking: StateFlow<SpeakState> get() = speaker.state

    /** Pasa al siguiente mensaje de la lectura. */
    fun skipSpeech() = speaker.skip()

    /** Deja de leer y apaga la lectura de respuestas. */
    fun muteSpeech() = setSpeakReplies(false)

    private fun addFile(file: SharedFile) {
        // Ya vino con el historial (recarga a mitad de la respuesta).
        if (_chat.value.items.any { item -> item is ChatItem.Lemo && item.files.any { it.id == file.id } }) return
        val key = streamKey ?: startStream()
        mutateLemo(key) { it.copy(files = it.files + fileItem(file)) }
    }

    private fun changeScreenTarget(target: String, label: String) {
        val previous = _chat.value.screenTarget
        _chat.update { it.copy(screenTarget = target) }
        if (previous != null && previous != target) {
            addItem(ChatItem.Note(nextKey(), "Ahora uso la pantalla de $label"))
        }
    }

    private fun resetChat(reason: String) {
        // Las que no se acaban siguen: solo empieza de cero lo que recuerda el modelo.
        if (isThread(_chat.value.sessionId)) {
            streamKey = null
            _chat.update { it.copy(items = it.items + ChatItem.Note(nextKey(), reason), busy = false, status = null) }
            return
        }
        // La llamada sigue (como en el escritorio): lo siguiente que se diga abre otra conversación.
        loadJob?.cancel()
        streamKey = null
        sendingNew = false
        speaker.stop()
        staleSessionId = null
        val previous = _chat.value.sessionId
        val input = _chat.value.input
        // Lo escrito se queda en la caja, que ahora es de una conversación nueva.
        if (previous != null && input.isNotBlank()) {
            repo.drafts.set(null, input)
            repo.drafts.removeIfSent(previous, input)
        }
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

    private fun showNotice(text: String) {
        val plan = parsePlan(text) ?: return addItem(ChatItem.Note(nextKey(), text))
        val (items, key) = putPlan(_chat.value.items, planKey, plan, nextKey())
        planKey = key
        _chat.update { it.copy(items = items) }
    }

    fun undoMemories(key: Long) {
        val card = _chat.value.items.find { it.key == key } as? ChatItem.Memories ?: return
        if (card.undo != UndoState.READY) return
        fun show(state: UndoState) = _chat.update { c ->
            c.copy(items = c.items.map { if (it is ChatItem.Memories && it.key == key) it.copy(undo = state) else it })
        }
        show(UndoState.WORKING)
        viewModelScope.launch {
            try {
                repo.forgetMemories(card.items)
                show(UndoState.DONE)
            } catch (e: LemoException) {
                show(UndoState.READY)
                toast(e.message)
            }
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

    // Al final de la clase: collect empieza en el acto y ya puede usar cualquiera de los campos de arriba.
    init {
        viewModelScope.launch { repo.config.collect { onConfigChanged(it) } }
        viewModelScope.launch { repo.events.collect { onLiveEvent(it) } }
        viewModelScope.launch { pager.state.collect { pages -> _sessions.update { it.copy(pages = pages) } } }
        viewModelScope.launch { repo.link.collect { if (it == LinkState.Live) reloadIfStale() } }
        if (repo.config.value != null) {
            showSavedSessions()
            refreshAll()
            // La primera vez se queda en la lista, que es donde se pide el permiso de los avisos.
            if (_hasMain.value && _backgroundAlerts.value != null) openMain()
        }
        viewModelScope.launch { watchStuckChat() }
    }

    private companion object {
        const val KEY_SPEAK = "speak_replies"

        const val KEY_VOICE_INTERRUPT = "call_voice_interrupt"
        const val KEY_USED_LINK = "used_pair_code"
        /** hostId del portátil que aún no tiene conversación principal. */
        const val KEY_NO_MAIN = "no_main_host"
        const val CALL_APOLOGY = "Perdona, hubo un problema."
        const val NEW_TITLE = "Nueva conversación"
        /** Refresco del detalle mientras una ejecución está en curso. */
        const val DETAIL_POLL_MS = 5_000L

        /** Agrupa varios tasks_changed seguidos en un solo refresco. */
        const val TASKS_DEBOUNCE_MS = 500L

        /** Estados en los que Lemo está ocupado (mismo criterio que el escritorio). */
        val BUSY_STATES = setOf("thinking", "talking", "working")

        /** Espera antes de poner al día la copia guardada tras un cambio. */
        const val SAVED_COPY_DELAY_MS = 4_000L

        const val MAIN_CHANGED_DELAY_MS = 300L
        const val BOTS_CHANGED_DELAY_MS = 300L

        /** Cada cuánto se comprueba un chat que lleva rato en «Pensando…». */
        const val BUSY_CHECK_MS = 20_000L
    }
}

/** Adjuntos por mensaje y tamaño máximo de cada uno (como ATTACHMENTS_MAX_COUNT y ATTACHMENT_MAX_BYTES del host). */
private const val MAX_ATTACHMENTS = 10
private const val MAX_ATTACHMENT_BYTES = 200L * 1024 * 1024
