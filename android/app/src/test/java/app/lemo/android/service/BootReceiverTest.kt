package app.lemo.android.service

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BootReceiverTest {
    @Test
    fun alertsComeBackAfterRebootAndUpdate() {
        assertTrue(stopsAlerts("android.intent.action.BOOT_COMPLETED"))
        assertTrue(stopsAlerts("android.intent.action.MY_PACKAGE_REPLACED"))
        // Otra app actualizada, o un aviso sin acción, no arrancan nada.
        assertFalse(stopsAlerts("android.intent.action.PACKAGE_REPLACED"))
        assertFalse(stopsAlerts(null))
    }
}
