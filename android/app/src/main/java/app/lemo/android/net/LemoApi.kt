package app.lemo.android.net

import app.lemo.android.protocol.AddressesResponse
import app.lemo.android.protocol.AgentSendResponse
import app.lemo.android.protocol.AgentSessionsResponse
import app.lemo.android.protocol.BrainStatus
import app.lemo.android.protocol.ErrorResponse
import app.lemo.android.protocol.LemoJson
import app.lemo.android.protocol.PairRequest
import app.lemo.android.protocol.PairResponse
import app.lemo.android.protocol.PingResponse
import app.lemo.android.protocol.SessionDetail
import app.lemo.android.protocol.SessionSummary
import java.io.IOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.security.cert.CertificateException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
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

    suspend fun brainStatus(c: LemoConnection): BrainStatus =
        decode(c, Request.Builder().get().url(c.baseUrl + "/v1/brain/status"), BrainStatus.serializer())

    suspend fun listSessions(c: LemoConnection): List<SessionSummary> =
        decode(
            c,
            Request.Builder().get().url(c.baseUrl + "/v1/agent/sessions"),
            AgentSessionsResponse.serializer(),
        ).items

    suspend fun getSession(c: LemoConnection, id: String): SessionDetail =
        decode(c, Request.Builder().get().url(c.baseUrl + "/v1/c/sessions/$id"), SessionDetail.serializer())

    /** Borrado lógico: lápida con deletedAt (se sincroniza con el escritorio). */
    suspend fun deleteSession(c: LemoConnection, id: String, deletedAt: Long) {
        val payload = buildJsonObject { put("deletedAt", deletedAt) }.toString()
        execute(c, Request.Builder().url(c.baseUrl + "/v1/c/sessions/$id").delete(payload.toRequestBody(jsonType)))
    }

    /** Envía un mensaje. `sessionId` null = conversación nueva. Devuelve el id de la conversación. */
    suspend fun send(c: LemoConnection, sessionId: String?, text: String): String {
        val payload = buildJsonObject {
            put("sessionId", if (sessionId == null) JsonNull else JsonPrimitive(sessionId))
            put("text", text)
        }.toString()
        val request = Request.Builder().url(c.baseUrl + "/v1/agent/send").post(payload.toRequestBody(jsonType))
        return decode(c, request, AgentSendResponse.serializer()).sessionId
    }

    suspend fun stop(c: LemoConnection, sessionId: String) {
        val payload = buildJsonObject { put("sessionId", sessionId) }.toString()
        execute(c, Request.Builder().url(c.baseUrl + "/v1/agent/stop").post(payload.toRequestBody(jsonType)))
    }

    suspend fun respondApproval(c: LemoConnection, id: String, allow: Boolean) {
        val payload = buildJsonObject {
            put("id", id)
            put("allow", allow)
        }.toString()
        execute(c, Request.Builder().url(c.baseUrl + "/v1/agent/approval").post(payload.toRequestBody(jsonType)))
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
