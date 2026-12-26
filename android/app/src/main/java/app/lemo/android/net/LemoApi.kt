package app.lemo.android.net

import app.lemo.android.protocol.AddressesResponse
import app.lemo.android.protocol.AgentSendResponse
import app.lemo.android.protocol.AgentUploadResponse
import app.lemo.android.protocol.AgentSessionsResponse
import app.lemo.android.protocol.BrainStatus
import app.lemo.android.protocol.AgentBotsResponse
import app.lemo.android.protocol.Bot
import app.lemo.android.protocol.BrainModels
import app.lemo.android.protocol.ErrorResponse
import app.lemo.android.protocol.Group
import app.lemo.android.protocol.LemoJson
import app.lemo.android.protocol.MAIN_ID
import app.lemo.android.protocol.MainPage
import app.lemo.android.protocol.PairRequest
import app.lemo.android.protocol.PairResponse
import app.lemo.android.protocol.PhoneSecretResponse
import app.lemo.android.protocol.PingResponse
import app.lemo.android.protocol.ScreenActionResponse
import app.lemo.android.protocol.PushRegisterResponse
import app.lemo.android.protocol.SearchResponse
import app.lemo.android.protocol.SearchResult
import app.lemo.android.protocol.SessionDetail
import app.lemo.android.protocol.SessionFileEntry
import app.lemo.android.protocol.SessionFilesResponse
import app.lemo.android.protocol.ScheduledTask
import app.lemo.android.protocol.SessionSummary
import app.lemo.android.protocol.TaskPatch
import app.lemo.android.protocol.TaskRun
import app.lemo.android.protocol.TaskRunStarted
import app.lemo.android.protocol.TaskRunsResponse
import app.lemo.android.protocol.TasksResponse
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.ConnectException
import java.net.URLEncoder
import java.net.NoRouteToHostException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.security.cert.CertificateException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.RequestBody
import okio.BufferedSink
import okio.source
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/** Error de Lemo: `message` ya está en español y puede mostrarse tal cual. */
class LemoException(
    message: String,
    /** Código HTTP, o 0 si no hubo respuesta (red, certificado…). */
    val status: Int = 0,
    /** Código de error del host ("busy", "brain_not_configured"…), si lo hay. */
    val code: String = "",
    /** true si no se llegó al portátil (conexión rehusada, sin ruta, tiempo de conexión agotado). */
    val unreachable: Boolean = false,
) : Exception(message)

/** Dirección base, token (si ya está emparejado) y cliente con el pin del certificado. */
class LemoConnection(
    val baseUrl: String,
    val token: String?,
    val client: OkHttpClient,
)

/** Llamadas REST a Lemo Host. El token nunca se escribe en logs ni en mensajes. */
object LemoApi {
    private val jsonType = "application/json; charset=utf-8".toMediaType()

    suspend fun ping(c: LemoConnection): PingResponse =
        decode(c, Request.Builder().get().url(c.baseUrl + "/v1/ping"), PingResponse.serializer())

    suspend fun pair(c: LemoConnection, body: PairRequest): PairResponse {
        val payload = LemoJson.encodeToString(PairRequest.serializer(), body)
        val request = Request.Builder()
            .url(c.baseUrl + "/v1/pair")
            .post(payload.toRequestBody(jsonType))
        return decode(c, request, PairResponse.serializer())
    }

    suspend fun unpair(c: LemoConnection) {
        execute(c, Request.Builder().url(c.baseUrl + "/v1/unpair").post("{}".toRequestBody(jsonType)))
    }

    /** IPv4 actuales del portátil (GET /v1/addresses). Los hosts antiguos responden 404. */
    suspend fun addresses(c: LemoConnection): AddressesResponse =
        decode(c, Request.Builder().get().url(c.baseUrl + "/v1/addresses"), AddressesResponse.serializer())

    suspend fun brainModels(c: LemoConnection, provider: String): BrainModels {
        val payload = buildJsonObject { put("provider", provider) }
        return decode(c, Request.Builder().url(c.baseUrl + "/v1/brain/models")
            .post(payload.toString().toRequestBody(jsonType)), BrainModels.serializer())
    }

    suspend fun selectBrain(c: LemoConnection, provider: String?, model: String, effort: String): BrainStatus {
        val payload = buildJsonObject {
            if (provider == null) put("reset", true)
            else {
                put("provider", provider)
                put("model", model)
                put("effort", effort)
            }
        }
        return decode(c, Request.Builder().url(c.baseUrl + "/v1/brain/selection")
            .put(payload.toString().toRequestBody(jsonType)), BrainStatus.serializer())
    }

    /** Tope de contexto del portátil (0 = el máximo del modelo). */
    suspend fun setBrainContextLimit(c: LemoConnection, tokens: Long): BrainStatus {
        val payload = buildJsonObject { put("contextLimit", tokens) }
        return decode(c, Request.Builder().url(c.baseUrl + "/v1/brain/settings")
            .put(payload.toString().toRequestBody(jsonType)), BrainStatus.serializer())
    }

    suspend fun brainStatus(c: LemoConnection): BrainStatus =
        decode(c, Request.Builder().get().url(c.baseUrl + "/v1/brain/status"), BrainStatus.serializer())

    /** Una página de la lista, desde `before` (el `next` de la anterior). Un host antiguo la manda entera. */
    suspend fun listSessions(c: LemoConnection, limit: Int, before: String?): AgentSessionsResponse {
        val from = before?.let { "&before=" + pathSegment(it) }.orEmpty()
        return decode(
            c,
            Request.Builder().get().url(c.baseUrl + "/v1/agent/sessions?limit=$limit$from"),
            AgentSessionsResponse.serializer(),
        )
    }

    suspend fun getSession(c: LemoConnection, id: String): SessionDetail =
        decode(c, Request.Builder().get().url(c.baseUrl + "/v1/c/sessions/$id"), SessionDetail.serializer())

    /** Los últimos días de una conversación sin fin, o los anteriores a `before`. null si ese bot o ese grupo ya no existe o el portátil es anterior. */
    suspend fun threadPage(c: LemoConnection, thread: String, before: String?): MainPage? = try {
        val from = before?.let { "before=" + pathSegment(it) }
        decode(c, Request.Builder().get().url(threadUrl(c, thread, from)), MainPage.serializer())
    } catch (e: LemoException) {
        if (e.status == 404 || e.status == 405) null else throw e
    }

    /** Borra un día de una conversación sin fin en todos los equipos. */
    suspend fun deleteThreadDay(c: LemoConnection, thread: String, day: String) {
        execute(c, Request.Builder().url(threadUrl(c, thread, "day=" + pathSegment(day))).delete())
    }

    /** Sin `thread` es la principal: así la pide también un portátil anterior a los bots. */
    private fun threadUrl(c: LemoConnection, thread: String, query: String?): String {
        val which = if (thread == MAIN_ID) null else "thread=" + pathSegment(thread)
        val all = listOfNotNull(which, query).joinToString("&")
        return c.baseUrl + "/v1/agent/main" + if (all.isEmpty()) "" else "?$all"
    }

    /** Los bots y los grupos. null si el portátil es anterior a los bots. */
    suspend fun bots(c: LemoConnection): AgentBotsResponse? = try {
        decode(c, Request.Builder().get().url(c.baseUrl + "/v1/agent/bots"), AgentBotsResponse.serializer())
    } catch (e: LemoException) {
        if (e.status == 404 || e.status == 405) null else throw e
    }

    /** Crea un bot (id vacío) o lo cambia. Devuelve cómo quedó. */
    suspend fun saveBot(c: LemoConnection, bot: Bot): Bot {
        val payload = LemoJson.encodeToString(Bot.serializer(), bot)
        return decode(c, Request.Builder().url(c.baseUrl + "/v1/agent/bots").post(payload.toRequestBody(jsonType)), Bot.serializer())
    }

    /** Borra el bot con su conversación, su diario y sus recuerdos, en todos los equipos. */
    suspend fun deleteBot(c: LemoConnection, id: String) {
        execute(c, Request.Builder().url(c.baseUrl + "/v1/agent/bots?id=" + pathSegment(id)).delete())
    }

    /** Crea un grupo (id vacío) o lo cambia. Devuelve cómo quedó. */
    suspend fun saveGroup(c: LemoConnection, group: Group): Group {
        val payload = LemoJson.encodeToString(Group.serializer(), group)
        return decode(c, Request.Builder().url(c.baseUrl + "/v1/agent/groups").post(payload.toRequestBody(jsonType)), Group.serializer())
    }

    /** Borra el grupo con su conversación y su diario, en todos los equipos. Sus bots siguen. */
    suspend fun deleteGroup(c: LemoConnection, id: String) {
        execute(c, Request.Builder().url(c.baseUrl + "/v1/agent/groups?id=" + pathSegment(id)).delete())
    }

    /** Archivos que compartió Lemo en la conversación. null si el portátil es anterior (404). */
    suspend fun sessionFiles(c: LemoConnection, id: String): List<SessionFileEntry>? = try {
        val url = c.baseUrl + "/v1/agent/sessions/" + pathSegment(id) + "/files"
        decode(c, Request.Builder().get().url(url), SessionFilesResponse.serializer()).items
    } catch (e: LemoException) {
        if (e.status == 404 || e.status == 405) null else throw e
    }

    /** Busca en todas las conversaciones (POST: la consulta no va en la URL). null si el portátil es anterior. */
    suspend fun search(c: LemoConnection, query: String): List<SearchResult>? = try {
        val payload = buildJsonObject { put("query", query) }.toString()
        val request = Request.Builder().url(c.baseUrl + "/v1/agent/search").post(payload.toRequestBody(jsonType))
        decode(c, request, SearchResponse.serializer()).items
    } catch (e: LemoException) {
        if (e.status == 404 || e.status == 405) null else throw e
    }

    /** Borrado lógico: lápida con deletedAt (se sincroniza con el escritorio). */
    suspend fun deleteSession(c: LemoConnection, id: String, deletedAt: Long) {
        val payload = buildJsonObject { put("deletedAt", deletedAt) }.toString()
        execute(c, Request.Builder().url(c.baseUrl + "/v1/c/sessions/$id").delete(payload.toRequestBody(jsonType)))
    }

    /** Olvida un recuerdo. Como las conversaciones, deja una lápida que llega al escritorio. */
    suspend fun deleteMemory(c: LemoConnection, id: String, deletedAt: Long) {
        val payload = buildJsonObject { put("deletedAt", deletedAt) }.toString()
        execute(c, Request.Builder().url(c.baseUrl + "/v1/c/memories/" + pathSegment(id)).delete(payload.toRequestBody(jsonType)))
    }

    /**
     * Envía un mensaje. `sessionId` null = conversación nueva. Devuelve el id de la conversación y si
     * quedó en cola (Lemo ya estaba trabajando en ella).
     * `attachments`: rutas en el portátil (de uploadAttachment) con su tipo MIME.
     */
    suspend fun send(
        c: LemoConnection,
        sessionId: String?,
        text: String,
        attachments: List<Pair<String, String>> = emptyList(),
        voiceCall: Boolean = false,
        clientId: String = "",
    ): AgentSendResponse {
        val payload = buildJsonObject {
            // Si Lemo está trabajando, el host encola el mensaje y avisa con este id al leerlo.
            if (clientId.isNotBlank()) put("clientId", clientId)
            put("sessionId", if (sessionId == null) JsonNull else JsonPrimitive(sessionId))
            put("text", text)
            // Dicho en una llamada de voz: el host pide una respuesta hablada y ofrece end_call.
            if (voiceCall) put("voiceCall", true)
            if (attachments.isNotEmpty()) {
                put(
                    "attachments",
                    buildJsonArray {
                        attachments.forEach { (path, mime) ->
                            add(buildJsonObject {
                                put("path", path)
                                if (mime.isNotBlank()) put("mime", mime)
                            })
                        }
                    },
                )
            }
        }.toString()
        val request = Request.Builder().url(c.baseUrl + "/v1/agent/send").post(payload.toRequestBody(jsonType))
        return decode(c, request, AgentSendResponse.serializer())
    }

    /**
     * Sube un adjunto del chat a la carpeta de recibidos del portátil (~/Lemo/Recibidos) en streaming.
     * `size` es la longitud exacta del contenido que da `open`.
     */
    suspend fun uploadAttachment(
        c: LemoConnection,
        name: String,
        mime: String,
        size: Long,
        open: () -> InputStream,
    ): AgentUploadResponse {
        val type = (mime.ifBlank { "application/octet-stream" }).toMediaTypeOrNull()
        val body = object : RequestBody() {
            override fun contentType() = type
            override fun contentLength() = size
            override fun writeTo(sink: BufferedSink) {
                open().use { input -> sink.writeAll(input.source()) }
            }
        }
        val url = c.baseUrl + "/v1/agent/upload?name=" + pathSegment(name)
        return try {
            decode(c, Request.Builder().url(url).put(body), AgentUploadResponse.serializer())
        } catch (e: LemoException) {
            // Hosts anteriores a los adjuntos no tienen esta ruta.
            if (e.status == 404 || e.status == 405) throw LemoException("Actualiza Lemo Host en el portátil para poder enviarle archivos.", e.status, e.code)
            throw e
        }
    }

    suspend fun stop(c: LemoConnection, sessionId: String) {
        val payload = buildJsonObject { put("sessionId", sessionId) }.toString()
        execute(c, Request.Builder().url(c.baseUrl + "/v1/agent/stop").post(payload.toRequestBody(jsonType)))
    }

    suspend fun respondApproval(c: LemoConnection, id: String, allow: Boolean, choice: Int? = null) {
        val payload = buildJsonObject {
            put("id", id)
            put("allow", allow)
            if (choice != null) put("choice", choice)
        }.toString()
        execute(c, Request.Builder().url(c.baseUrl + "/v1/agent/approval").post(payload.toRequestBody(jsonType)))
    }

    // ---------- Teléfono (herramienta phone del cerebro) ----------

    /** Dice al cerebro qué ha encendido el usuario (ver/controlar) y el tamaño de las capturas. */
    suspend fun phoneStatus(c: LemoConnection, see: Boolean, control: Boolean, width: Int, height: Int, device: String) {
        val payload = buildJsonObject {
            put("see", see)
            put("control", control)
            put("width", width)
            put("height", height)
            if (device.isNotBlank()) put("device", device)
        }.toString()
        try {
            execute(c, Request.Builder().url(c.baseUrl + "/v1/agent/phone/status").post(payload.toRequestBody(jsonType)))
        } catch (e: LemoException) {
            if (e.status == 404 || e.status == 405) throw LemoException("Actualiza Lemo Host en el portátil para que Lemo pueda usar tu teléfono.", e.status, e.code)
            throw e
        }
    }

    /** Da al portátil el token de FCM y la clave de los avisos. false: no puede avisar por FCM (sin clave, o anterior). */
    suspend fun registerPush(c: LemoConnection, token: String, key: String): Boolean = try {
        val payload = buildJsonObject {
            put("token", token)
            put("key", key)
        }.toString()
        val request = Request.Builder().url(c.baseUrl + "/v1/agent/push").put(payload.toRequestBody(jsonType))
        decode(c, request, PushRegisterResponse.serializer()).available
    } catch (e: LemoException) {
        if (e.status == 404 || e.status == 405) false else throw e
    }

    suspend fun unregisterPush(c: LemoConnection) {
        execute(c, Request.Builder().url(c.baseUrl + "/v1/agent/push").delete())
    }

    /** El evento llegó por la conexión: el portátil no lo manda también por FCM. */
    suspend fun ackPush(c: LemoConnection, epoch: String, seq: Long) {
        val payload = buildJsonObject {
            put("epoch", epoch)
            put("seq", seq)
        }.toString()
        execute(c, Request.Builder().url(c.baseUrl + "/v1/agent/push/ack").post(payload.toRequestBody(jsonType)))
    }

    /** Resultado de una acción del teléfono. `image`: JPEG en base64 (sin prefijo). Nunca se registra. */
    suspend fun phoneResult(c: LemoConnection, id: String, ok: Boolean, text: String, image: String?, width: Int, height: Int) {
        val payload = buildJsonObject {
            put("id", id)
            put("ok", ok)
            put("text", text)
            if (image != null) {
                put("image", image)
                put("width", width)
                put("height", height)
            }
        }.toString()
        execute(c, Request.Builder().url(c.baseUrl + "/v1/agent/phone/result").post(payload.toRequestBody(jsonType)))
    }

    /** Recoge (una vez) el texto de un type de formulario seguro. 404 si ya no está. */
    suspend fun phoneSecret(c: LemoConnection, id: String): PhoneSecretResponse {
        val payload = buildJsonObject { put("id", id) }.toString()
        val request = Request.Builder().url(c.baseUrl + "/v1/agent/phone/secret").post(payload.toRequestBody(jsonType))
        return decode(c, request, PhoneSecretResponse.serializer())
    }

    // ---------- Formularios seguros (herramienta secure_form) ----------

    /** Manda lo que escribió el usuario (values) o cancela (values = null). Nunca se registra. */
    suspend fun submitSecureForm(c: LemoConnection, id: String, values: Map<String, String>?) {
        val payload = buildJsonObject {
            put("id", id)
            if (values == null) put("cancel", true)
            else putJsonObject("values") { values.forEach { (k, v) -> put(k, v) } }
        }.toString()
        execute(c, Request.Builder().url(c.baseUrl + "/v1/agent/secure-form").post(payload.toRequestBody(jsonType)))
    }

    // ---------- Pantalla del portátil ----------

    /**
     * Una acción de pantalla en el portátil (screenshot, left_click, type, key, scroll…), con los mismos
     * nombres y argumentos que usa Lemo. El texto tecleado nunca se registra.
     */
    suspend fun screenAction(c: LemoConnection, name: String, input: JsonObject): ScreenActionResponse {
        val payload = buildJsonObject {
            put("name", name)
            put("input", input)
        }.toString()
        val request = Request.Builder().url(c.baseUrl + "/v1/screen/action").post(payload.toRequestBody(jsonType))
        return decode(c, request, ScreenActionResponse.serializer())
    }

    // ---------- Tareas programadas e historial ----------

    suspend fun listTasks(c: LemoConnection): TasksResponse =
        decode(c, Request.Builder().get().url(c.baseUrl + "/v1/tasks"), TasksResponse.serializer())

    /** Pausa o activa una tarea (PATCH). Devuelve la tarea ya actualizada. */
    suspend fun setTaskEnabled(c: LemoConnection, id: String, enabled: Boolean): ScheduledTask {
        val request = Request.Builder()
            .url(taskUrl(c, id))
            .patch(TaskPatch(enabled = enabled).toJson().toRequestBody(jsonType))
        return decode(c, request, ScheduledTask.serializer())
    }

    suspend fun deleteTask(c: LemoConnection, id: String) {
        execute(c, Request.Builder().url(taskUrl(c, id)).delete())
    }

    /** Ejecuta la tarea ya, sin cambiar su horario. Devuelve la conversación donde queda. */
    suspend fun runTask(c: LemoConnection, id: String): String {
        val request = Request.Builder().url(taskUrl(c, id) + "/run").post("{}".toRequestBody(jsonType))
        return decode(c, request, TaskRunStarted.serializer()).sessionId
    }

    suspend fun taskRuns(c: LemoConnection, id: String): List<TaskRun> =
        decode(
            c,
            Request.Builder().get().url(taskUrl(c, id) + "/runs"),
            TaskRunsResponse.serializer(),
        ).items

    /** Captura JPEG de una ejecución. Máximo MAX_SHOT_BYTES; si es mayor, error. */
    suspend fun taskShot(c: LemoConnection, id: String, runId: String, n: Int): ByteArray {
        val url = taskUrl(c, id) + "/runs/" + pathSegment(runId) + "/shots/$n"
        return fetchBytes(c, Request.Builder().get().url(url).header("Accept", "image/jpeg"), MAX_SHOT_BYTES)
    }

    private fun taskUrl(c: LemoConnection, id: String): String = c.baseUrl + "/v1/tasks/" + pathSegment(id)

    /** Codifica un segmento de ruta (el id no puede romper la URL). */
    private fun pathSegment(value: String): String = URLEncoder.encode(value, "UTF-8").replace("+", "%20")

    /** Como execute(), pero devuelve bytes y corta si el cuerpo supera `maxBytes`. */
    private suspend fun fetchBytes(c: LemoConnection, builder: Request.Builder, maxBytes: Long): ByteArray =
        withContext(Dispatchers.IO) {
            c.token?.let { builder.header("Authorization", "Bearer $it") }
            try {
                c.client.newCall(builder.build()).execute().use { response ->
                    if (!response.isSuccessful) throw httpError(response.code, response.body?.string().orEmpty())
                    val body = response.body ?: throw LemoException("El portátil no envió la imagen.")
                    if (body.contentLength() > maxBytes) throw LemoException(TOO_BIG)
                    body.byteStream().use { readCapped(it, maxBytes) }
                }
            } catch (e: IOException) {
                throw networkError(e)
            }
        }

    private fun readCapped(input: InputStream, maxBytes: Long): ByteArray {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(16 * 1024)
        while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            if (out.size().toLong() + read > maxBytes) throw LemoException(TOO_BIG)
            out.write(buffer, 0, read)
        }
        return out.toByteArray()
    }

    /** Ejecuta la petición con Bearer (si hay token) y devuelve el cuerpo si fue 2xx. */
    private suspend fun execute(c: LemoConnection, builder: Request.Builder): String =
        withContext(Dispatchers.IO) {
            c.token?.let { builder.header("Authorization", "Bearer $it") }
            builder.header("Accept", "application/json")
            try {
                c.client.newCall(builder.build()).execute().use { response ->
                    val text = response.body?.string().orEmpty()
                    if (!response.isSuccessful) throw httpError(response.code, text)
                    text
                }
            } catch (e: IOException) {
                throw networkError(e)
            }
        }

    private suspend fun <T> decode(
        c: LemoConnection,
        builder: Request.Builder,
        serializer: KSerializer<T>,
    ): T {
        val text = execute(c, builder)
        return try {
            LemoJson.decodeFromString(serializer, text)
        } catch (e: Exception) {
            throw LemoException("La respuesta del portátil no se entiende. ¿Es Lemo Host actualizado?")
        }
    }
}

/** Tamaño máximo de una captura de tarea (JPEG). */
private const val MAX_SHOT_BYTES = 2L * 1024 * 1024

private const val TOO_BIG = "La captura es demasiado grande."

/** Convierte una respuesta de error HTTP en LemoException con el mensaje del host. */
internal fun httpError(status: Int, body: String): LemoException {
    val parsed = try {
        LemoJson.decodeFromString(ErrorResponse.serializer(), body)
    } catch (e: Exception) {
        null
    }
    val fallback = when (status) {
        401 -> "Este móvil ya no está emparejado con el portátil."
        429 -> "Demasiados intentos. Espera un momento y vuelve a intentarlo."
        else -> "El portátil respondió con un error ($status)."
    }
    val message = parsed?.message?.takeIf { it.isNotBlank() } ?: fallback
    return LemoException(message, status, parsed?.error.orEmpty())
}

/**
 * Fallo al abrir la conexión (no llega al portátil en esa dirección): rehusada, sin ruta, host
 * desconocido o tiempo de conexión agotado. Solo en estos casos tiene sentido probar otra dirección.
 */
internal fun isUnreachable(e: Throwable): Boolean = generateSequence(e) { it.cause }.any {
    it is ConnectException ||
        it is UnknownHostException ||
        it is NoRouteToHostException ||
        (it is SocketTimeoutException && it.message?.contains("connect", ignoreCase = true) == true)
}

/** Traduce un fallo de red a un mensaje comprensible en español. */
internal fun networkError(e: IOException): LemoException {
    // El gestor de confianza lanza CertificateException; OkHttp la envuelve en SSLException (IOException).
    val certificate = generateSequence<Throwable>(e) { it.cause }.any { it is CertificateException }
    if (certificate) {
        return LemoException(
            "El certificado del portátil ya no coincide. Si reinstalaste Lemo Host, vuelve a emparejar el móvil.",
        )
    }
    val unreachable = isUnreachable(e)
    return when {
        unreachable -> LemoException(NO_CONNECTION, unreachable = true)
        e is SocketTimeoutException -> LemoException("El portátil tarda demasiado en responder.")
        else -> LemoException(NO_CONNECTION)
    }
}

private const val NO_CONNECTION =
    "No se pudo conectar con el portátil. Revisa que esté encendido y en la misma red (o Tailscale)."
