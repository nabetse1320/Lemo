package app.lemo.android.service

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.content.ContextCompat
import app.lemo.android.data.appRepository

/** Preferencia «Avisos con la app cerrada» y arranque/parada del servicio. */
object BackgroundAlerts {
    /** Mismo archivo de preferencias que el resto de ajustes de la app. */
    private const val PREFS = "lemo_prefs"
    private const val KEY = "background_alerts"

    /** Lo que eligió el usuario; null si aún no se ha decidido (primer uso). */
    fun preference(context: Context): Boolean? {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return if (prefs.contains(KEY)) prefs.getBoolean(KEY, false) else null
    }

    fun save(context: Context, on: Boolean) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY, on).apply()
    }

    /**
     * Arranca el servicio en primer plano, salvo que los avisos ya lleguen por FCM. Si el sistema no lo
     * permite ahora, se reintenta al abrir la app.
     */
    fun start(context: Context) {
        if (appRepository(context).config.value?.pushReady == true) return
        try {
            ContextCompat.startForegroundService(context, Intent(context, LemoConnectionService::class.java))
        } catch (e: IllegalStateException) {
            // Arranque desde segundo plano no permitido por el sistema: no pasa nada, se reintenta.
        }
    }

    fun stop(context: Context) {
        context.stopService(Intent(context, LemoConnectionService::class.java))
    }

    /** Permiso de notificaciones (obligatorio desde Android 13). */
    fun notificationsAllowed(context: Context): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED

    /** Xiaomi, Redmi y POCO no dejan que un aviso abra una app cerrada sin «Inicio automático». */
    fun needsAutostart(): Boolean = Build.MANUFACTURER.equals("Xiaomi", ignoreCase = true)

    /** Abre la ficha de Lemo en los ajustes del móvil. */
    fun openAppSettings(context: Context) {
        context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}")))
    }

    /** true si Android ya no restringe la batería de Lemo. */
    fun batteryUnrestricted(context: Context): Boolean =
        context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName)

    /** Abre el permiso de «sin restricciones de batería» de Lemo; si no existe, los ajustes generales. */
    fun openBatterySettings(context: Context) {
        val direct = Intent(
            Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
            Uri.parse("package:${context.packageName}"),
        )
        try {
            context.startActivity(direct)
        } catch (e: ActivityNotFoundException) {
            try {
                context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            } catch (inner: ActivityNotFoundException) {
                // Sin ajustes de batería en este móvil: no hay nada que abrir.
            }
        }
    }
}
