package app.lemo.android.push

import app.lemo.android.data.LiveEvent
import app.lemo.android.protocol.LemoJson
import app.lemo.android.protocol.parseAgentEvent
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

private const val IV_BYTES = 12
private const val TAG_BITS = 128

/** Lo que trae un aviso por FCM: el evento con lo justo para la notificación. */
@Serializable
data class PushContent(
    val sessionId: String = "",
    val at: Long = 0L,
    /** Título de la conversación; vacío si no hay. */
    val title: String = "",
    val event: JsonObject,
) {
    val live: LiveEvent get() = LiveEvent(sessionId, parseAgentEvent(event), at)
}

/** Clave nueva para los avisos de este móvil; solo la conocen él y su portátil. */
fun newPushKey(): String = Base64.getEncoder().encodeToString(ByteArray(32).also(SecureRandom()::nextBytes))

/**
 * Descifra un aviso (src/host/push/hub.ts): base64 de iv + AES-256-GCM + sello, atado al deviceId.
 * null si no es de este emparejamiento o está dañado.
 */
fun openPush(sealed: String, key: String, deviceId: String): PushContent? = try {
    val raw = Base64.getDecoder().decode(sealed)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    val secret = SecretKeySpec(Base64.getDecoder().decode(key), "AES")
    cipher.init(Cipher.DECRYPT_MODE, secret, GCMParameterSpec(TAG_BITS, raw, 0, IV_BYTES))
    cipher.updateAAD(deviceId.toByteArray())
    val plain = cipher.doFinal(raw, IV_BYTES, raw.size - IV_BYTES)
    LemoJson.decodeFromString(PushContent.serializer(), String(plain, Charsets.UTF_8))
} catch (e: Exception) {
    null
}
