package app.lemo.android.phone

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.provider.Settings

/**
 * Enciende y apaga de verdad el servicio de accesibilidad de Lemo en Android, sin pasar por los ajustes.
 *
 * Hace falta WRITE_SECURE_SETTINGS, que Android no deja pedir en pantalla: se da una vez desde un PC
 *   adb shell pm grant app.lemo.android android.permission.WRITE_SECURE_SETTINGS
 * y se conserva al reiniciar y al actualizar Lemo. Sin él, el servicio sigue activo con «Controlar el
 * teléfono» apagado, y algunas apps de banco (Nu) no dejan entrar mientras haya uno activo.
 *
 * Solo se usa para esto: quitar o poner a Lemo en la lista de servicios activos, sin tocar los demás.
 */
object AccessibilitySwitch {
    fun allowed(context: Context): Boolean =
        context.checkSelfPermission(Manifest.permission.WRITE_SECURE_SETTINGS) == PackageManager.PERMISSION_GRANTED

    /** Deja el servicio encendido o apagado en Android. false si no se pudo (falta el permiso o el sistema no deja). */
    fun set(context: Context, on: Boolean): Boolean {
        if (!allowed(context)) return false
        val resolver = context.contentResolver
        val service = ComponentName(context, LemoAccessibilityService::class.java).flattenToString()
        return try {
            val before = Settings.Secure.getString(resolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
            val after = enabledServices(before, service, on)
            if (after == before.orEmpty()) return true
            Settings.Secure.putString(resolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, after)
        } catch (e: SecurityException) {
            false
        }
    }
}

/**
 * La lista de servicios activos de Android («paquete/clase», separados por «:») con [service] puesto o
 * quitado. Conserva los demás tal como están. Android admite la clase abreviada («paquete/.Clase»).
 */
internal fun enabledServices(current: String?, service: String, on: Boolean): String {
    val all = current.orEmpty().split(':').filter { it.isNotBlank() }
    val present = all.any { fullName(it) == fullName(service) }
    return when {
        on && !present -> all + service
        !on && present -> all.filter { fullName(it) != fullName(service) }
        else -> return current.orEmpty()
    }.joinToString(":")
}

private fun fullName(component: String): String {
    val (pkg, cls) = component.trim().split('/', limit = 2).takeIf { it.size == 2 } ?: return component.trim()
    return if (cls.startsWith(".")) "$pkg/$pkg$cls" else "$pkg/$cls"
}
