package app.lemo.android.net

import app.lemo.android.protocol.formatFingerprint
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager
import okhttp3.OkHttpClient

/** Huella SHA-256 del certificado (DER), en formato "AB:CD:…". */
fun certificateFingerprint(cert: X509Certificate): String =
    formatFingerprint(MessageDigest.getInstance("SHA-256").digest(cert.encoded))

/**
 * Acepta cualquier certificado y recuerda la huella del primero. Solo se usa para el sondeo
 * (GET /v1/ping) antes de emparejar: el usuario compara la huella antes de enviar el código.
 */
class ProbeTrustManager : X509TrustManager {
    /** Huella del certificado visto en el último handshake; null si no hubo ninguno. */
    @Volatile
    var fingerprint: String? = null
        private set

    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        // No se presentan certificados de cliente.
    }

    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        val leaf = chain?.firstOrNull() ?: throw CertificateException("El portátil no envió certificado.")
        fingerprint = certificateFingerprint(leaf)
    }

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}

/**
 * Solo acepta el certificado cuya huella coincide con la emparejada. El certificado del host es
 * autofirmado: no hay CA que validar, así que el pin ES la seguridad.
 */
class PinnedTrustManager(private val expectedFingerprint: String) : X509TrustManager {
    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        // No se presentan certificados de cliente.
    }

    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        val leaf = chain?.firstOrNull() ?: throw CertificateException("El portátil no envió certificado.")
        if (!certificateFingerprint(leaf).equals(expectedFingerprint, ignoreCase = true)) {
            throw CertificateException("El certificado del portátil ya no coincide con el emparejado.")
        }
    }

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}

/**
 * Cliente HTTP con el gestor de confianza indicado. El nombre del host no se verifica: el
 * certificado es autofirmado y la comprobación real es el pin.
 */
fun newHostClient(
    trust: X509TrustManager,
    connectTimeoutMs: Long = 10_000L,
    readTimeoutMs: Long = 30_000L,
): OkHttpClient {
    val context = SSLContext.getInstance("TLS")
    context.init(null, arrayOf<TrustManager>(trust), SecureRandom())
    return OkHttpClient.Builder()
        .sslSocketFactory(context.socketFactory, trust)
        .hostnameVerifier { _, _ -> true }
        .connectTimeout(connectTimeoutMs, TimeUnit.MILLISECONDS)
        .readTimeout(readTimeoutMs, TimeUnit.MILLISECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()
}
