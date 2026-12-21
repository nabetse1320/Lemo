package app.lemo.android.data

import app.lemo.android.protocol.AgentUploadResponse
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import app.lemo.android.LemoApp
import app.lemo.android.files.FileDownloader
import app.lemo.android.files.SavedFile
import app.lemo.android.net.LemoApi
import app.lemo.android.net.LemoConnection
import app.lemo.android.net.LemoException
import app.lemo.android.net.PinnedTrustManager
import app.lemo.android.net.ProbeTrustManager
import app.lemo.android.net.isUnreachable
import app.lemo.android.net.newHostClient
import app.lemo.android.protocol.AgentEvent
import app.lemo.android.protocol.AgentEnvelope
import app.lemo.android.protocol.BrainStatus
import app.lemo.android.protocol.EventCursor
import app.lemo.android.protocol.HOST_PROTOCOL_VERSION
import app.lemo.android.protocol.HostAddress
import app.lemo.android.protocol.LemoJson
import app.lemo.android.protocol.PairLink
import app.lemo.android.protocol.PairRequest
import app.lemo.android.protocol.ReconnectBackoff
import app.lemo.android.protocol.ScreenActionResponse
import kotlinx.serialization.json.JsonObject
import app.lemo.android.protocol.ScheduledTask
import app.lemo.android.protocol.SessionDetail
import app.lemo.android.protocol.SessionSummary
import app.lemo.android.protocol.SharedFile
import app.lemo.android.protocol.TaskRun
import app.lemo.android.protocol.TasksResponse
import app.lemo.android.protocol.isIpv4
import app.lemo.android.protocol.normalizeFingerprint
import app.lemo.android.protocol.normalizePairCode
import app.lemo.android.protocol.parseAgentEvent
import app.lemo.android.protocol.parseEnvelope
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener
import okhttp3.sse.EventSources
import java.util.concurrent.TimeUnit

/**
 * Evento del host ya tipado, con la conversación a la que pertenece ("" = global) y la hora que
 * le puso el host (epoch en ms; 0 si no la trae). Sirve para no avisar de eventos antiguos.
 */
data class LiveEvent(val sessionId: String, val event: AgentEvent, val at: Long = 0L)

/** Estado de la conexión SSE, para mostrarlo en la lista de conversaciones. */
sealed interface LinkState {
    /** La app está en segundo plano o no hay portátil emparejado. */
    data object Stopped : LinkState
    data object Connecting : LinkState
    data object Live : LinkState

    /** Sin conexión: se reintenta dentro de `seconds` segundos. */
    data class Retrying(val seconds: Int) : LinkState
}

/** Resultado del sondeo: dirección, nombre y huella del certificado que se mostró al usuario. */
data class ProbeResult(val address: HostAddress, val hostName: String, val fingerprint: String)

/**
 * Único punto de acceso a Lemo Host: emparejamiento, llamadas REST y el flujo SSE de eventos.
 * Guarda la configuración cifrada (token y huella) y mantiene una sola conexión de eventos.
 *
 * El flujo SSE vive mientras la app está en primer plano O el servicio de avisos está activo
 * (ver service/LemoConnectionService.kt). Nunca hay dos conexiones a la vez.
 */
class LemoRepository(context: Context, private val scope: CoroutineScope) {
    private val appContext = context.applicationContext
    private val store = SecureStore(appContext)
    private val downloader = FileDownloader(appContext)

    /**
     * Capturas de tareas ya descargadas (JPEG crudo, no decodificado: pesa mucho menos). Las menos
     * usadas recientemente salen primero. Clave "taskId/runId/n". Se vacía al emparejar o desemparejar.
     */
    private val shotCache = object : LinkedHashMap<String, ByteArray>(SHOT_CACHE_SIZE, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, ByteArray>?): Boolean =
            size > SHOT_CACHE_SIZE
    }

    private val _config = MutableStateFlow(loadConfig())

    /** Configuración de emparejamiento; null si no hay portátil emparejado. */
    val config: StateFlow<HostConfig?> = _config.asStateFlow()

    private val _link = MutableStateFlow<LinkState>(LinkState.Stopped)
    val link: StateFlow<LinkState> = _link.asStateFlow()

    private val _events = MutableSharedFlow<LiveEvent>(
        extraBufferCapacity = 512,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )

    /** Eventos del host en orden. Un Resync/Resumed indica que hay que recargar. */
    val events: SharedFlow<LiveEvent> = _events.asSharedFlow()

    private val cursor = EventCursor()
    private var foreground = false

    /** El servicio de avisos en segundo plano está activo (lo fija el propio servicio). */
    private var serviceActive = false

    /** Lemo flotante está activo (lo fija overlay/FloatingService). */
    private var overlayActive = false

    /** La app está en primer plano (true) o en segundo plano (false). */
    val isForeground: Boolean get() = foreground

    /**
     * Diferencia entre el reloj del portátil y el del móvil (ms), medida con la cabecera Date de la
     * conexión de eventos. Los «at» de los eventos son del reloj del portátil: para saber si un aviso
     * es reciente hay que compararlos con hostNow(), no con el reloj del móvil (pueden ir desfasados).
     */
    @Volatile
    private var hostClockOffsetMs = 0L

    /** Hora actual según el reloj del portátil (estimada). */
    fun hostNow(): Long = System.currentTimeMillis() + hostClockOffsetMs
    private var running = false
    private var source: EventSource? = null
    private var retryJob: Job? = null
    private var attempt = 0

    /**
     * Número de la conexión actual. Cada `stopEvents()` lo incrementa: los callbacks de una
     * conexión cancelada llegan tarde y se ignoran, así no pisan la conexión nueva.
     */
    @Volatile
    private var generation = 0

    /** Clientes con el pin de la huella ya usada (se reutilizan para la conexión keep-alive). */
    private var clientCache: Pair<String, OkHttpClient>? = null

    /** Protege los cambios de la configuración guardada (dirección, direcciones conocidas). */
    private val configLock = Any()

    /** Una sola búsqueda de dirección alternativa a la vez (REST y SSE pueden fallar a la vez). */
    private val failoverMutex = Mutex()

    /** Red por defecto del móvil (wifi, datos…). Al cambiar, la conexión de eventos se rehace. */
    @Volatile
    private var currentNetwork: Network? = null

    /** Se pide GET /v1/addresses una vez por conexión de eventos, al abrirse. */
    @Volatile
    private var addressCheckPending = false

    init {
        watchNetwork()
    }

    // ---------- Emparejamiento ----------

    /** Sondeo sin confianza previa: obtiene la huella para que el usuario la compare. */
    suspend fun probe(address: HostAddress, timeoutMs: Long = PROBE_TIMEOUT_MS): ProbeResult =
        withContext(Dispatchers.IO) {
            val trust = ProbeTrustManager()
            val client = newHostClient(trust, connectTimeoutMs = timeoutMs, readTimeoutMs = timeoutMs)
            val ping = try {
                LemoApi.ping(LemoConnection(address.baseUrl, null, client))
            } finally {
                // El cliente del sondeo es de un solo uso: se cierran sus conexiones.
                client.connectionPool.evictAll()
            }
            if (ping.app != "lemo-host") {
                throw LemoException("Esa dirección no parece ser Lemo Host.")
            }
            if (ping.protocol > HOST_PROTOCOL_VERSION) {
                throw LemoException("Lemo Host es más nuevo que esta app. Actualiza Lemo para Android.")
            }
            val fingerprint = trust.fingerprint
                ?: throw LemoException("No se pudo leer el certificado del portátil.")
            ProbeResult(address, ping.hostName, fingerprint)
        }

    /** Empareja con el código de un solo uso (paso manual); guarda la configuración cifrada. */
    suspend fun pair(probe: ProbeResult, code: String): HostConfig =
        completePairing(probe.address, probe.fingerprint, probe.hostName, code, addresses = emptyList())

    /**
     * Emparejamiento desde el QR o el enlace lemo://pair. Prueba las direcciones en orden con
     * tiempo corto; la primera que responda debe tener la huella del enlace (la que muestra el PC).
     * No hace falta comparar la huella a mano: el enlace salió del propio PC.
     */
    suspend fun pairWithLink(link: PairLink): HostConfig {
        var reached: ProbeResult? = null
        for (ip in link.addresses) {
            try {
                reached = probe(HostAddress(ip, link.port), timeoutMs = QUICK_TIMEOUT_MS)
                break
            } catch (e: LemoException) {
                // Otra dirección: se sigue con la siguiente. Cualquier otro error (no es Lemo, etc.) se muestra.
                if (!e.unreachable) throw e
            }
        }
        val found = reached ?: throw LemoException(NOT_REACHABLE)
        if (normalizeFingerprint(found.fingerprint) != link.fingerprintHex) {
            throw LemoException(FINGERPRINT_MISMATCH)
        }
        return completePairing(found.address, found.fingerprint, found.hostName, link.code, link.addresses)
    }

    /** Canjea el código por el token (con el pin de la huella) y guarda la configuración. */
    private suspend fun completePairing(
        address: HostAddress,
        fingerprint: String,
        hostName: String,
        code: String,
        addresses: List<String>,
    ): HostConfig = withContext(Dispatchers.IO) {
        val connection = LemoConnection(address.baseUrl, null, pinnedClient(fingerprint))
        val response = LemoApi.pair(
            connection,
            PairRequest(code = normalizePairCode(code), deviceName = deviceName()),
        )
        val config = HostConfig(
            address = address.host,
            port = address.port,
            token = response.token,
            fingerprint = fingerprint,
            hostName = response.hostName.ifBlank { hostName },
            hostId = response.hostId,
            deviceId = response.deviceId,
            addresses = addresses,
        )
        // Si ya había otro portátil emparejado, su flujo de eventos se cierra antes de cambiar la configuración.
        stopEvents()
        store.put(CONFIG_KEY, LemoJson.encodeToString(HostConfig.serializer(), config))
        cursor.reset()
        clearShotCache()
        _config.value = config
        startEvents()
        config
    }

    /** Revoca el token en el host y borra la configuración local. */
    suspend fun unpair() {
        try {
            authed { LemoApi.unpair(it) }
        } catch (e: LemoException) {
            // Si no hay red, se olvida igual en este móvil.
        } finally {
            forgetLocal()
        }
    }

    // ---------- Llamadas REST (con token) ----------

    suspend fun brainModels(provider: String) = authed { LemoApi.brainModels(it, provider).models }
    suspend fun selectBrain(provider: String?, model: String, effort: String) =
        authed { LemoApi.selectBrain(it, provider, model, effort) }

    suspend fun brainStatus(): BrainStatus = authed { LemoApi.brainStatus(it) }

    suspend fun setBrainContextLimit(tokens: Long): BrainStatus = authed { LemoApi.setBrainContextLimit(it, tokens) }

    suspend fun listSessions(): List<SessionSummary> = authed { LemoApi.listSessions(it) }

    suspend fun getSession(id: String): SessionDetail = authed { LemoApi.getSession(it, id) }

    suspend fun deleteSession(id: String) = authed { LemoApi.deleteSession(it, id, System.currentTimeMillis()) }

    suspend fun sendMessage(
        sessionId: String?,
        text: String,
        attachments: List<Pair<String, String>> = emptyList(),
        voiceCall: Boolean = false,
        clientId: String = "",
    ): app.lemo.android.protocol.AgentSendResponse = authed { LemoApi.send(it, sessionId, text, attachments, voiceCall, clientId) }

    /** Sube un adjunto a ~/Lemo/Recibidos en el portátil (ver LemoApi.uploadAttachment). */
    suspend fun uploadAttachment(name: String, mime: String, size: Long, open: () -> java.io.InputStream): AgentUploadResponse =
        authed { LemoApi.uploadAttachment(it, name, mime, size, open) }

    suspend fun stop(sessionId: String) = authed { LemoApi.stop(it, sessionId) }

    suspend fun phoneStatus(see: Boolean, control: Boolean, width: Int, height: Int, device: String) =
        authed { LemoApi.phoneStatus(it, see, control, width, height, device) }

    suspend fun phoneResult(id: String, ok: Boolean, text: String, image: String?, width: Int, height: Int) =
        authed { LemoApi.phoneResult(it, id, ok, text, image, width, height) }

    suspend fun respondApproval(id: String, allow: Boolean, choice: Int? = null) = authed { LemoApi.respondApproval(it, id, allow, choice) }

    suspend fun phoneSecret(id: String) = authed { LemoApi.phoneSecret(it, id) }

    /** values = null: cancelar el formulario. */
    suspend fun submitSecureForm(id: String, values: Map<String, String>?) = authed { LemoApi.submitSecureForm(it, id, values) }

    /** Acción en la pantalla del portátil (captura, clic, escribir…). Ver LemoApi.screenAction. */
    suspend fun screenAction(name: String, input: JsonObject = JsonObject(emptyMap())): ScreenActionResponse =
        authed { LemoApi.screenAction(it, name, input) }

    /** Descarga un archivo compartido a Descargas (o a la carpeta privada en Android 8-9). */
    suspend fun download(file: SharedFile, onProgress: (Float) -> Unit): SavedFile =
        authed { downloader.download(it, file, onProgress) }

    // ---------- Tareas programadas ----------

    suspend fun listTasks(): TasksResponse = authed { LemoApi.listTasks(it) }

    suspend fun setTaskEnabled(id: String, enabled: Boolean): ScheduledTask =
        authed { LemoApi.setTaskEnabled(it, id, enabled) }

    suspend fun deleteTask(id: String) = authed { LemoApi.deleteTask(it, id) }

    /** Ejecuta la tarea ya (sin cambiar su horario). Devuelve la conversación donde queda. 409 = ocupado. */
    suspend fun runTask(id: String): String = authed { LemoApi.runTask(it, id) }

    suspend fun taskRuns(id: String): List<TaskRun> = authed { LemoApi.taskRuns(it, id) }

    /**
     * Captura JPEG de una ejecución. Pasa por la caché LRU: una captura ya descargada no vuelve a
     * pedirse. La decodificación a imagen la hace quien la muestra (fuera del hilo principal).
     */
    suspend fun taskShot(taskId: String, runId: String, n: Int): ByteArray {
        val key = "$taskId/$runId/$n"
        synchronized(shotCache) { shotCache[key] }?.let { return it }
        val bytes = authed { LemoApi.taskShot(it, taskId, runId, n) }
        synchronized(shotCache) { shotCache[key] = bytes }
        return bytes
    }

    private fun clearShotCache() {
        synchronized(shotCache) { shotCache.clear() }
    }

    // ---------- Flujo de eventos (SSE) ----------

    /** La app está en primer plano (true) o en segundo plano (false). Llamado desde LemoApp. */
    fun setForeground(value: Boolean) {
        val wasForeground = foreground
        foreground = value
        if (value && !wasForeground && running) {
            // El flujo siguió abierto en segundo plano (servicio o Lemo flotante), pero con el móvil
            // dormido el socket suele morir sin aviso. Se rehace ya: el cursor reproduce lo perdido.
            restartEvents()
            return
        }
        updateStream()
    }

    /**
     * Cierra la conexión actual y abre otra al momento (sin espera). Para cuando se sospecha que
     * la actual está muerta aunque no haya fallado: cambio de red o vuelta a primer plano.
     */
    private fun restartEvents() {
        if (!running || _config.value == null) return
        retryJob?.cancel()
        retryJob = null
        attempt = 0
        _events.tryEmit(LiveEvent("", AgentEvent.Resumed))
        connect()
    }

    /** Vigila la red por defecto: al pasar de wifi a datos (o al revés) el socket viejo ya no sirve. */
    private fun watchNetwork() {
        val manager = appContext.getSystemService(ConnectivityManager::class.java) ?: return
        try {
            manager.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    val previous = currentNetwork
                    currentNetwork = network
                    // La primera llamada llega al registrarse: no es un cambio.
                    if (previous != null && previous != network) scope.launch { restartEvents() }
                }

                override fun onLost(network: Network) {
                    if (currentNetwork == network) currentNetwork = null
                }
            })
        } catch (e: Exception) {
            // Sin permiso o sin servicio de red: se sigue con el tiempo de lectura como red de seguridad.
        }
    }

    /** El servicio de avisos arranca (true) o para (false). Llamado desde LemoConnectionService. */
    fun setServiceActive(value: Boolean) {
        serviceActive = value
        updateStream()
    }

    /** Lemo flotante está encendido (true) o apagado (false). Llamado desde overlay/FloatingService. */
    fun setOverlayActive(value: Boolean) {
        overlayActive = value
        updateStream()
    }

    /** El flujo debe correr si hay primer plano, servicio de avisos o Lemo flotante; si no, se cierra. */
    private fun updateStream() {
        if (foreground || serviceActive || overlayActive) startEvents() else stopEvents()
    }

    /** Abre el flujo si hay que correrlo y hay portátil emparejado. */
    private fun startEvents() {
        if (running || _config.value == null) return
        running = true
        attempt = 0
        // Al volver a primer plano (o arrancar el servicio) se refrescan permisos pendientes y la lista.
        _events.tryEmit(LiveEvent("", AgentEvent.Resumed))
        connect()
    }

    /** Cierra el flujo. El cursor se conserva para reconectar después. */
    fun stopEvents() {
        running = false
        generation++
        retryJob?.cancel()
        retryJob = null
        source?.cancel()
        source = null
        _link.value = LinkState.Stopped
    }

    private fun connect() {
        val config = _config.value ?: return
        // Nunca dos conexiones a la vez: la anterior (si quedara) se invalida y se cierra antes.
        generation++
        source?.cancel()
        source = null
        val connection = connectionFor(config)
        // El host manda «: ping» cada 20 s (AGENT_SSE_PING_MS). Si en SSE_READ_TIMEOUT_MS no llega nada,
        // la conexión está muerta (wifi caída, móvil dormido, NAT que la olvidó): falla y se reconecta.
        // Sin este límite, el chat se quedaba en «Pensando…» sin recibir nunca la respuesta.
        val events = connection.client.newBuilder().readTimeout(SSE_READ_TIMEOUT_MS, TimeUnit.MILLISECONDS).build()
        val request = Request.Builder()
            .url(connection.baseUrl + "/v1/agent/events" + cursor.query())
            .header("Authorization", "Bearer ${config.token}")
            .header("Accept", "text/event-stream")
            .build()
        addressCheckPending = true
        _link.value = LinkState.Connecting
        source = EventSources.createFactory(events).newEventSource(request, listenerFor(generation))
    }

    /** Callbacks de la conexión número `gen`; si ya no es la actual, se ignoran. */
    private fun listenerFor(gen: Int) = object : EventSourceListener() {
        override fun onOpen(eventSource: EventSource, response: Response) {
            if (gen != generation) return
            attempt = 0
            response.headers.getDate("Date")?.let { hostClockOffsetMs = it.time - System.currentTimeMillis() }
            _link.value = LinkState.Live
            if (addressCheckPending) {
                addressCheckPending = false
                scope.launch { refreshAddresses() }
            }
        }

        override fun onEvent(eventSource: EventSource, id: String?, type: String?, data: String) {
            if (gen != generation) return
            handleData(data)
        }

        override fun onFailure(eventSource: EventSource, t: Throwable?, response: Response?) {
            if (gen != generation) return
            source = null
            if (response?.code == 401) {
                forgetLocal()
                return
            }
            if (running) {
                // Solo un fallo de conexión (no llega a esa dirección) justifica probar otra dirección.
                scheduleReconnect(unreachable = response == null && t != null && isUnreachable(t))
            }
        }

        override fun onClosed(eventSource: EventSource) {
            if (gen != generation) return
            source = null
            if (running) scheduleReconnect()
        }
    }

    /** Aplica un mensaje SSE: descarta duplicados y avisa de reinicios del host. */
    internal fun handleData(data: String) {
        val envelope: AgentEnvelope = try {
            parseEnvelope(data)
        } catch (e: Exception) {
            return
        }
        when (cursor.accept(envelope)) {
            EventCursor.Verdict.FRESH -> _events.tryEmit(
                LiveEvent(envelope.sessionId, parseAgentEvent(envelope.event), envelope.at),
            )
            EventCursor.Verdict.EPOCH_CHANGED -> _events.tryEmit(LiveEvent("", AgentEvent.Resync))
            EventCursor.Verdict.DUPLICATE -> Unit
        }
    }

    /**
     * Reintento con la espera de siempre. Si el fallo fue de conexión, antes de reconectar se
     * prueba una pasada por las demás direcciones del portátil.
     */
    private fun scheduleReconnect(unreachable: Boolean = false) {
        val delayMs = ReconnectBackoff.delayMs(attempt)
        attempt++
        _link.value = LinkState.Retrying(((delayMs + 999) / 1000).toInt())
        retryJob?.cancel()
        val failed = _config.value
        retryJob = scope.launch {
            delay(delayMs)
            if (!running) return@launch
            if (unreachable && failed != null) failover(failed)
            if (running) connect()
        }
    }

    // ---------- Varias direcciones ----------

    /**
     * Tras un fallo de conexión: prueba el resto de direcciones del mismo portátil (una sola pasada,
     * con el mismo pin y tiempo corto) y guarda la que responda como `address`. Devuelve la
     * configuración que funciona ahora, o null si ninguna responde.
     */
    private suspend fun failover(failed: HostConfig): HostConfig? = failoverMutex.withLock {
        val current = _config.value ?: return@withLock null
        // Otra llamada ya cambió de dirección mientras esperábamos: basta con usar la nueva.
        if (current.address != failed.address || current.port != failed.port) return@withLock current
        for (candidate in current.candidateAddresses.filterNot { it == current.address }) {
            if (answersPing(current, candidate)) {
                updateConfig { it.copy(address = candidate) }
                return@withLock _config.value
            }
        }
        null
    }

    /** GET /v1/ping con el pin del portátil y tiempo corto: ¿responde esta dirección? */
    private suspend fun answersPing(config: HostConfig, host: String): Boolean = withContext(Dispatchers.IO) {
        val client = newHostClient(
            PinnedTrustManager(config.fingerprint),
            connectTimeoutMs = FAILOVER_TIMEOUT_MS,
            readTimeoutMs = FAILOVER_TIMEOUT_MS,
        )
        try {
            val ping = LemoApi.ping(LemoConnection(HostAddress(host, config.port).baseUrl, null, client))
            ping.app == "lemo-host"
        } catch (e: LemoException) {
            false
        } finally {
            client.connectionPool.evictAll()
        }
    }

    /**
     * Pide las direcciones actuales del portátil (GET /v1/addresses) y guarda la lista si cambió.
     * `address` no se toca: la llamada acaba de funcionar con la dirección que está en uso.
     * Un host antiguo (404) o cualquier error se ignoran en silencio.
     */
    private suspend fun refreshAddresses() {
        val reported = try {
            authed { LemoApi.addresses(it) }
        } catch (e: LemoException) {
            return
        }
        val list = reported.addresses.filter(::isIpv4).distinct().take(MAX_HOST_ADDRESSES)
        if (list.isEmpty()) return
        updateConfig { if (it.addresses == list) null else it.copy(addresses = list) }
    }

    // ---------- Internos ----------

    /**
     * Ejecuta una llamada con el token. Un 401 desemparejra este móvil. Si no se llega a la
     * dirección, se prueba una pasada por las demás y la llamada se repite una vez.
     */
    private suspend fun <T> authed(block: suspend (LemoConnection) -> T): T {
        val config = _config.value
            ?: throw LemoException("No estás emparejado con ningún portátil.", status = 401)
        try {
            return block(connectionFor(config))
        } catch (e: LemoException) {
            if (e.status == 401) forgetLocal()
            if (!e.unreachable) throw e
            val working = failover(config) ?: throw e
            return try {
                block(connectionFor(working))
            } catch (retry: LemoException) {
                if (retry.status == 401) forgetLocal()
                throw retry
            }
        }
    }

    private fun connectionFor(config: HostConfig): LemoConnection =
        LemoConnection(config.baseUrl, config.token, pinnedClient(config.fingerprint))

    /** Guarda y publica un cambio de la configuración. Si `transform` devuelve null, no cambia nada. */
    private fun updateConfig(transform: (HostConfig) -> HostConfig?) {
        synchronized(configLock) {
            val current = _config.value ?: return
            val next = transform(current) ?: return
            store.put(CONFIG_KEY, LemoJson.encodeToString(HostConfig.serializer(), next))
            _config.value = next
        }
    }

    @Synchronized
    private fun pinnedClient(fingerprint: String): OkHttpClient {
        clientCache?.takeIf { it.first == fingerprint }?.let { return it.second }
        val client = newHostClient(PinnedTrustManager(fingerprint))
        clientCache = fingerprint to client
        return client
    }

    /** Borra la configuración local y para el flujo de eventos. */
    private fun forgetLocal() {
        stopEvents()
        store.remove(CONFIG_KEY)
        cursor.reset()
        clientCache = null
        clearShotCache()
        _config.value = null
    }

    private fun loadConfig(): HostConfig? {
        val raw = store.get(CONFIG_KEY) ?: return null
        return try {
            LemoJson.decodeFromString(HostConfig.serializer(), raw)
        } catch (e: Exception) {
            null
        }
    }

    private fun deviceName(): String {
        val maker = Build.MANUFACTURER.orEmpty().replaceFirstChar { it.uppercaseChar() }
        return "$maker ${Build.MODEL}".trim()
    }

    private companion object {
        const val CONFIG_KEY = "host_config"

        /** Sondeo manual (red normal). */
        const val PROBE_TIMEOUT_MS = 10_000L

        /** Emparejamiento por QR: varias direcciones en orden, así que tiempo corto. */
        const val QUICK_TIMEOUT_MS = 5_000L

        /** Cambio de dirección tras un fallo: unos segundos por dirección, no minutos. */
        const val FAILOVER_TIMEOUT_MS = 3_000L

        const val MAX_HOST_ADDRESSES = 8

        /** Silencio máximo en el flujo de eventos: tres pings del host (cada 20 s). */
        const val SSE_READ_TIMEOUT_MS = 60_000L

        const val NOT_REACHABLE =
            "No llego al portátil. Comprueba que estás en la misma red o que Tailscale está activo en el móvil."
        const val FINGERPRINT_MISMATCH = "La huella no coincide: ese código no es de tu portátil."

        /** Capturas de tareas guardadas en memoria (cada una es un JPEG, ver taskShot). */
        const val SHOT_CACHE_SIZE = 24
    }
}

/**
 * Nombre del portátil y dirección a la que se emparejó este móvil.
 * `addresses` son todas las IPv4 que conoce el móvil (red local y Tailscale); una configuración
 * guardada antes de existir este campo se lee con la lista vacía.
 */
@kotlinx.serialization.Serializable
data class HostConfig(
    val address: String,
    val port: Int,
    val token: String,
    /** Huella SHA-256 del certificado ("AB:CD:…"): el pin. */
    val fingerprint: String,
    val hostName: String,
    val hostId: String,
    val deviceId: String,
    val addresses: List<String> = emptyList(),
) {
    val baseUrl: String get() = HostAddress(address, port).baseUrl

    /** Direcciones a probar, en orden: la actual primero y después las demás, sin repetir. */
    val candidateAddresses: List<String> get() = (listOf(address) + addresses).distinct()
}

/** Acceso a la aplicación desde el repositorio (para los ViewModels). */
fun appRepository(context: Context): LemoRepository = (context.applicationContext as LemoApp).repository
