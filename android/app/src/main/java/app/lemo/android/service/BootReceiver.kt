package app.lemo.android.service

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import app.lemo.android.data.appRepository

/**
 * Android para el servicio de avisos al reiniciar el móvil y al actualizar Lemo. En los dos casos
 * vuelve a arrancarlo si el usuario los dejó activados, está emparejado y no llegan por FCM.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (!stopsAlerts(intent.action)) return
        if (BackgroundAlerts.preference(context) != true) return
        if (appRepository(context).config.value == null) return
        BackgroundAlerts.start(context)
    }
}

/** Avisos del sistema tras los que el servicio queda parado; con ambos se puede arrancar en segundo plano. */
internal fun stopsAlerts(action: String?): Boolean =
    action == Intent.ACTION_BOOT_COMPLETED || action == Intent.ACTION_MY_PACKAGE_REPLACED
