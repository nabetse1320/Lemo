package app.lemo.android.phone

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.Base64
import android.util.DisplayMetrics
import android.view.WindowManager
import app.lemo.android.protocol.PhoneScale
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.delay

/** Una captura lista para el modelo: JPEG en base64 y su tamaño (coordenadas de [PhoneScale]). */
class PhoneShot(val base64: String, val width: Int, val height: Int)

/** Tamaño real de la pantalla (en píxeles) y su densidad. */
fun realScreen(context: Context): Triple<Int, Int, Int> {
    val wm = context.getSystemService(WindowManager::class.java)
    val dpi = context.resources.displayMetrics.densityDpi
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val b = wm.maximumWindowMetrics.bounds
        Triple(b.width(), b.height(), dpi)
    } else {
        val m = DisplayMetrics()
        @Suppress("DEPRECATION")
        wm.defaultDisplay.getRealMetrics(m)
        Triple(m.widthPixels, m.heightPixels, dpi)
    }
}

/** Aviso de Android para dejar ver la pantalla. Desde Android 14 pide la pantalla entera: con una sola app Lemo no vería las demás. */
fun captureIntent(context: Context): Intent {
    val mpm = context.getSystemService(MediaProjectionManager::class.java)
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        mpm.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
    } else {
        mpm.createScreenCaptureIntent()
    }
}

fun currentScale(context: Context): PhoneScale {
    val (w, h) = realScreen(context)
    return PhoneScale(w, h)
}

/**
 * Captura de pantalla con MediaProjection. Una sola pantalla virtual durante todo el permiso (en
 * Android 14+ el permiso sirve para una sola); se guarda el último fotograma y se convierte a JPEG
 * solo cuando el cerebro pide una captura. Nunca guarda capturas en disco.
 */
class ScreenCapture(
    private val context: Context,
    private val projection: MediaProjection,
    private val onStopped: () -> Unit,
) {
    private val thread = HandlerThread("lemo-capture").apply { start() }
    private val handler = Handler(thread.looper)
    private val lock = Any()
    private var latest: Image? = null

    @Volatile
    private var lastFrameAt = 0L
    private var scale: PhoneScale = currentScale(context)
    private var reader: ImageReader
    private var display: VirtualDisplay? = null

    @Volatile
    private var released = false

    init {
        // Android 14+: hay que registrar el callback antes de crear la pantalla virtual.
        projection.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                release()
                onStopped()
            }
        }, handler)
        reader = newReader(scale)
        display = projection.createVirtualDisplay(
            "Lemo",
            scale.shotWidth,
            scale.shotHeight,
            context.resources.displayMetrics.densityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            reader.surface,
            null,
            handler,
        )
    }

    private fun newReader(s: PhoneScale): ImageReader =
        ImageReader.newInstance(s.shotWidth, s.shotHeight, PixelFormat.RGBA_8888, 3).apply {
            setOnImageAvailableListener({ r ->
                val img = try {
                    r.acquireLatestImage()
                } catch (e: IllegalStateException) {
                    null
                } ?: return@setOnImageAvailableListener
                synchronized(lock) {
                    latest?.close()
                    latest = img
                    lastFrameAt = SystemClock.uptimeMillis()
                }
            }, handler)
        }

    /** Si el teléfono giró, ajusta la pantalla virtual al nuevo tamaño. */
    private fun ensureSize() {
        val now = currentScale(context)
        if (now.shotWidth == scale.shotWidth && now.shotHeight == scale.shotHeight) return
        val old = reader
        val next = newReader(now)
        synchronized(lock) {
            latest?.close()
            latest = null
            lastFrameAt = 0L
        }
        display?.resize(now.shotWidth, now.shotHeight, context.resources.displayMetrics.densityDpi)
        display?.surface = next.surface
        reader = next
        scale = now
        old.close()
    }

    /**
     * Espera un fotograma posterior a `after` (SystemClock.uptimeMillis) y lo devuelve como JPEG. Si en
     * FRAME_WAIT_MS no llega ninguno, es que la pantalla no ha cambiado y vale el último. null si no hay ninguno.
     */
    suspend fun capture(after: Long): PhoneShot? {
        if (released) return null
        ensureSize()
        val deadline = SystemClock.uptimeMillis() + if (lastFrameAt == 0L) FIRST_FRAME_WAIT_MS else FRAME_WAIT_MS
        while (lastFrameAt <= after && SystemClock.uptimeMillis() < deadline) delay(30)
        val bitmap = synchronized(lock) {
            val img = latest ?: return null
            toBitmap(img)
        }
        return try {
            val out = ByteArrayOutputStream()
            bitmap.compress(Bitmap.CompressFormat.JPEG, 70, out)
            PhoneShot(Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP), bitmap.width, bitmap.height)
        } finally {
            bitmap.recycle()
        }
    }

    private fun toBitmap(img: Image): Bitmap {
        val plane = img.planes[0]
        val pixelStride = plane.pixelStride
        val rowPadding = plane.rowStride - pixelStride * img.width
        val padded = Bitmap.createBitmap(img.width + rowPadding / pixelStride, img.height, Bitmap.Config.ARGB_8888)
        plane.buffer.rewind()
        padded.copyPixelsFromBuffer(plane.buffer)
        if (padded.width == img.width) return padded
        val cropped = Bitmap.createBitmap(padded, 0, 0, img.width, img.height)
        padded.recycle()
        return cropped
    }

    fun release() {
        if (released) return
        released = true
        synchronized(lock) {
            latest?.close()
            latest = null
        }
        try {
            display?.release()
        } catch (e: RuntimeException) {
            // Ya liberada.
        }
        display = null
        reader.close()
        try {
            projection.stop()
        } catch (e: RuntimeException) {
            // Ya parada.
        }
        thread.quitSafely()
    }

    private companion object {
        const val FRAME_WAIT_MS = 300L
        const val FIRST_FRAME_WAIT_MS = 800L
    }
}
