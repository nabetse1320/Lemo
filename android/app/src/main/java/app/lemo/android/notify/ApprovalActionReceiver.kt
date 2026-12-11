package app.lemo.android.notify

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import app.lemo.android.LemoApp
import app.lemo.android.net.LemoException
import kotlinx.coroutines.launch

/**
 * Atiende «Permitir» / «No» de la notificación de permiso: llama a POST /v1/agent/approval con
 * el cliente del portátil emparejado y después quita el aviso.
 */
class ApprovalActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getStringExtra(EXTRA_ID)?.takeIf { it.isNotEmpty() } ?: return
        val allow = intent.getBooleanExtra(EXTRA_ALLOW, false)
        val app = context.applicationContext as LemoApp
        val pending = goAsync()
        app.appScope.launch {
            try {
                app.repository.respondApproval(id, allow)
                LemoNotifier.cancelApproval(app, id)
            } catch (e: LemoException) {
                if (e.status == 404) {
                    // Ya no estaba pendiente: el aviso sobra.
                    LemoNotifier.cancelApproval(app, id)
                } else {
                    // Sin red u otro error: el aviso se queda para reintentar o responder en la app.
                    Handler(Looper.getMainLooper()).post {
                        Toast.makeText(app, "No se pudo enviar tu respuesta. Ábrela en Lemo.", Toast.LENGTH_LONG).show()
                    }
                }
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        const val ACTION = "app.lemo.android.APPROVAL_ANSWER"
        const val EXTRA_ID = "approval_id"
        const val EXTRA_ALLOW = "approval_allow"
    }
}
