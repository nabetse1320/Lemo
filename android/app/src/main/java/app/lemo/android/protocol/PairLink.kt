package app.lemo.android.protocol

import java.net.URLDecoder

// Enlace de emparejamiento que muestra Lemo en el PC (como QR) y que el móvil abre con lemo://pair.
// Formato: lemo://pair?v=1&n=<nombre>&a=<ipv4,ipv4,…>&p=<puerto>&c=<código>&f=<huella hex>
// Este archivo es puro (sin Android): se prueba en la JVM.

/** Versión del formato de enlace que entiende esta app. */
const val PAIR_LINK_VERSION = "1"

/** Máximo de direcciones IPv4 en un enlace (red local y Tailscale, con holgura). */
const val PAIR_LINK_MAX_ADDRESSES = 8

private const val PAIR_LINK_PREFIX = "lemo://pair?"
private const val PAIR_LINK_MAX_NAME = 100
private val IPV4 = Regex("(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)(\\.(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)){3}")
private val FINGERPRINT_HEX = Regex("[0-9A-F]{64}")

/**
 * Datos de un enlace de emparejamiento ya validados.
 * `fingerprintHex` son 64 caracteres hexadecimales en mayúsculas, sin dos puntos.
 */
data class PairLink(
    val hostName: String,
    val addresses: List<String>,
    val port: Int,
    /** Código de emparejamiento normalizado (8 caracteres, sin guiones). */
    val code: String,
    val fingerprintHex: String,
)

/** Interpreta el texto de un enlace o QR de Lemo. Devuelve null si no es válido. */
fun parsePairLink(text: String): PairLink? {
    val trimmed = text.trim()
    if (!trimmed.regionMatches(0, PAIR_LINK_PREFIX, 0, PAIR_LINK_PREFIX.length, ignoreCase = true)) return null

    val params = HashMap<String, String>()
    for (part in trimmed.substring(PAIR_LINK_PREFIX.length).split('&')) {
        if (part.isEmpty()) continue
        val key = part.substringBefore('=')
        val raw = if (part.contains('=')) part.substringAfter('=') else ""
        val value = try {
            URLDecoder.decode(raw, "UTF-8")
        } catch (e: IllegalArgumentException) {
            return null
        }
        // Un parámetro repetido es ambiguo: se rechaza el enlace entero.
        if (params.put(key, value) != null) return null
    }

    if (params["v"] != PAIR_LINK_VERSION) return null

    val hostName = params["n"]?.trim()
        ?.takeIf { it.isNotEmpty() && it.length <= PAIR_LINK_MAX_NAME && it.none(Char::isISOControl) }
        ?: return null

    val addresses = params["a"]?.split(',')
        ?.takeIf { it.size in 1..PAIR_LINK_MAX_ADDRESSES && it.all(::isIpv4) }
        ?.distinct()
        ?: return null

    val port = params["p"]
        ?.takeIf { it.isNotEmpty() && it.all { c -> c in '0'..'9' } }
        ?.toIntOrNull()
        ?.takeIf { it in 1..65535 }
        ?: return null

    val code = normalizePairCode(params["c"] ?: return null)
    if (code.length != PAIR_CODE_LENGTH) return null

    // Formato estricto: 64 hexadecimales, sin dos puntos (el PC lo genera así).
    val fingerprint = (params["f"] ?: return null).uppercase()
    if (!FINGERPRINT_HEX.matches(fingerprint)) return null

    return PairLink(
        hostName = hostName,
        addresses = addresses,
        port = port,
        code = code,
        fingerprintHex = fingerprint,
    )
}

/** Dirección IPv4 en notación decimal con cuatro octetos (sin ceros a la izquierda). */
fun isIpv4(text: String): Boolean = IPV4.matches(text)

/** Deja solo los dígitos hexadecimales y los pasa a mayúsculas: "ab:cd…" -> "ABCD…". */
fun normalizeFingerprint(text: String): String =
    text.filter { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }.uppercase()
