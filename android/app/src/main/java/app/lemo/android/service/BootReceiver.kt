package app.lemo.android.service

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import app.lemo.android.data.appRepository

/** Tras reiniciar el móvil, vuelve a arrancar los avisos si el usuario los dejó activados y está emparejado. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        if (BackgroundAlerts.preference(context) != true) return
        if (appRepository(context).config.value == null) return
        BackgroundAlerts.start(context)
    }
}
