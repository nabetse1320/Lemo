package app.lemo.android.overlay

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import app.lemo.android.LemoApp
import app.lemo.android.phone.captureIntent

/**
 * Pide a Android el permiso para ver la pantalla desde la burbuja, sin pasar por la app: una ventana
 * flotante no puede recibir la respuesta del aviso del sistema. No tiene interfaz: al responder se cierra
 * y queda delante la app que se estaba usando.
 */
class CaptureRequestActivity : ComponentActivity() {
    private val request = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val data = result.data
        if (result.resultCode == Activity.RESULT_OK && data != null) {
            FloatingService.startCapture(this, result.resultCode, data)
        } else {
            notice("Sin el permiso de captura, Lemo no puede ver tu pantalla.")
        }
        finish()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Recreada (al girar el móvil): el aviso ya está puesto y la respuesta llega aquí.
        if (savedInstanceState != null) return
        try {
            request.launch(captureIntent(this))
        } catch (e: ActivityNotFoundException) {
            notice("Este teléfono no deja capturar la pantalla.")
            finish()
        }
    }

    override fun finish() {
        super.finish()
        (application as LemoApp).floatingWindow?.comeBack()
    }

    private fun notice(text: String) = Toast.makeText(applicationContext, text, Toast.LENGTH_LONG).show()

    companion object {
        fun intent(context: Context): Intent =
            Intent(context, CaptureRequestActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION)
    }
}
