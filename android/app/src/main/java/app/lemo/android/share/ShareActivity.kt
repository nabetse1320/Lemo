package app.lemo.android.share

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import app.lemo.android.LemoApp
import app.lemo.android.MainActivity

/**
 * «Lemo» en el menú Compartir. No tiene interfaz: entrega lo compartido a MainActivity, en la tarea
 * de Lemo, para no dejar una segunda copia de la app dentro de la tarea de la otra.
 */
class ShareActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Recreada o relanzada desde recientes: ya se entregó.
        val replayed = savedInstanceState != null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        if (!replayed) deliver()
        finish()
    }

    private fun deliver() {
        if ((application as LemoApp).repository.config.value == null) {
            notice("Primero empareja Lemo con tu portátil; después podrás compartirle cosas.")
            startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            return
        }
        val content = readShared(intent, packageName)
        if (content.isEmpty) {
            notice("Lemo no puede recibir eso.")
            return
        }
        try {
            startActivity(forwardIntent(this, content))
        } catch (e: SecurityException) {
            // La otra app no dio permiso para leer lo que manda.
            notice("No pude abrir lo compartido.")
        }
    }

    private fun notice(text: String) = Toast.makeText(applicationContext, text, Toast.LENGTH_LONG).show()
}
