package app.lemo.android.protocol

import kotlinx.serialization.Serializable

// Protocolo de Lemo Host (ver src/shared/host-protocol.ts del escritorio).
// Este archivo es puro (sin Android): se prueba en la JVM.

const val HOST_DEFAULT_PORT = 47821

/** Versión del protocolo que entiende esta app. Un host con una versión mayor se rechaza. */
const val HOST_PROTOCOL_VERSION = 1

/** Longitud del código de emparejamiento, sin guiones. */
const val PAIR_CODE_LENGTH = 8

/** Normaliza un código tecleado: "k7q2-9xma" -> "K7Q29XMA". */
fun normalizePairCode(code: String): String = code.uppercase().replace(Regex("[^0-9A-Z]"), "")

/** Huella SHA-256 del certificado en formato "AB:CD:…" (32 bytes en mayúsculas). */
fun formatFingerprint(sha256: ByteArray): String =
    sha256.joinToString(":") { String.format("%02X", it.toInt() and 0xFF) }

/** Huella corta para comparar a simple vista: los 6 primeros bytes ("AB:CD:EF:01:23:45"). */
fun fingerprintShort(fingerprint: String): String =
    fingerprint.uppercase().split(':').take(6).joinToString(":")

/** Dirección del portátil tecleada por el usuario (IP o nombre, puerto opcional). */
data class HostAddress(val host: String, val port: Int = HOST_DEFAULT_PORT) {
    val baseUrl: String
        get() = if (host.contains(':')) "https://[$host]:$port" else "https://$host:$port"

    override fun toString(): String = if (host.contains(':')) "[$host]:$port" else "$host:$port"
}

/**
 * Interpreta lo que escribe el usuario: "192.168.1.20", "192.168.1.20:47821", "https://lemo.local/".
 * Devuelve null si no es una dirección válida.
 */
fun parseHostAddress(input: String): HostAddress? {
    val text = input.trim().removePrefix("https://").removePrefix("http://").substringBefore('/').trim()
    if (text.isEmpty() || text.any { it.isWhitespace() }) return null

    val colons = text.count { it == ':' }
    return when {
        // host:puerto (un solo ':' => no es IPv6)
        colons == 1 -> {
            val host = text.substringBefore(':')
            val port = text.substringAfter(':').toIntOrNull()?.takeIf { it in 1..65535 } ?: return null
            if (host.isEmpty()) null else HostAddress(host, port)
        }
        // [IPv6]:puerto o [IPv6]
        text.startsWith('[') && text.contains(']') -> {
            val host = text.substringAfter('[').substringBefore(']')
            val rest = text.substringAfter(']')
            val port = if (rest.isEmpty()) {
                HOST_DEFAULT_PORT
            } else {
                rest.removePrefix(":").toIntOrNull()?.takeIf { it in 1..65535 } ?: return null
            }
            if (host.isEmpty()) null else HostAddress(host, port)
        }
        // Sin puerto (o IPv6 sin corchetes)
        else -> HostAddress(text, HOST_DEFAULT_PORT)
    }
}

/** Respuesta de GET /v1/ping (sin autenticación). */
@Serializable
data class PingResponse(
    val app: String = "",
    val protocol: Int = 0,
    val version: String = "",
    val hostId: String = "",
    val hostName: String = "",
)

/** Respuesta de POST /v1/pair. */
@Serializable
data class PairResponse(
    val token: String,
    val deviceId: String = "",
    val hostId: String = "",
    val hostName: String = "",
)

@Serializable
data class PairRequest(val code: String, val deviceName: String)

/** Respuesta de GET /v1/addresses (con Bearer): IPv4 actuales del portátil, primero la red local. */
@Serializable
data class AddressesResponse(val addresses: List<String> = emptyList(), val port: Int = 0)

/** Error con el formato del host: { error, message (en español) }. */
@Serializable
data class ErrorResponse(val error: String = "", val message: String = "")

/** Permiso pendiente de BrainStatus.approvals. */
@Serializable
data class PendingApproval(
    val id: String,
    val sessionId: String = "",
    val summary: String = "",
    val at: Long = 0L,
    /** "handoff": el usuario tiene que hacer algo en el portátil; "" = permiso normal. */
    val kind: String = "",
) {
    val isHandoff: Boolean get() = kind == "handoff"
}

/** Estado del cerebro del host (GET /v1/brain/status). */
@Serializable
data class BrainStatus(
    val configured: Boolean = false,
    val provider: String = "",
    val model: String = "",
    val account: String? = null,
    val reason: String? = null,
    val busy: List<String> = emptyList(),
    val approvals: List<PendingApproval> = emptyList(),
)

/** Resumen de una conversación (GET /v1/agent/sessions). */
@Serializable
data class SessionSummary(
    val id: String,
    val title: String = "",
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L,
    val messageCount: Int = 0,
    val provider: String = "",
    val model: String = "",
)

@Serializable
data class AgentSessionsResponse(val items: List<SessionSummary> = emptyList())

/** Respuesta de POST /v1/agent/send (202): la conversación a la que va el mensaje. */
@Serializable
data class AgentSendResponse(val sessionId: String)

/** Un turno de una conversación completa (GET /v1/c/sessions/:id). */
@Serializable
data class SessionTurn(val role: String, val text: String = "", val at: Long = 0L)

/** Conversación completa (GET /v1/c/sessions/:id). */
@Serializable
data class SessionDetail(
    val id: String,
    val title: String = "",
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L,
    val provider: String = "",
    val model: String = "",
    val messages: List<SessionTurn> = emptyList(),
)

/** Archivo compartido por Lemo en la respuesta (evento file_shared). */
@Serializable
data class SharedFile(
    val id: String,
    val name: String,
    val size: Long = 0L,
    /** "host" si el archivo está en el portátil; "pc" si está en el escritorio. */
    val machine: String = "host",
    /** Ruta absoluta en el equipo de origen: se usa para GET /v1/tools/download?path=. */
    val path: String,
    val hostName: String? = null,
)
