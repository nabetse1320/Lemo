package app.lemo.android.phone

import org.junit.Assert.assertEquals
import org.junit.Test

class AccessibilitySwitchTest {
    private val lemo = "app.lemo.android/app.lemo.android.phone.LemoAccessibilityService"
    private val talkback = "com.google.android.marvin.talkback/.TalkBackService"

    @Test
    fun enciende_sin_tocar_los_demas_servicios() {
        assertEquals(lemo, enabledServices(null, lemo, true))
        assertEquals(lemo, enabledServices("", lemo, true))
        assertEquals("$talkback:$lemo", enabledServices(talkback, lemo, true))
    }

    @Test
    fun apaga_solo_a_lemo() {
        assertEquals("", enabledServices(lemo, lemo, false))
        assertEquals(talkback, enabledServices("$lemo:$talkback", lemo, false))
        assertEquals("$talkback:otra.app/.Servicio", enabledServices("$talkback:$lemo:otra.app/.Servicio", lemo, false))
    }

    @Test
    fun reconoce_el_nombre_abreviado() {
        val short = "app.lemo.android/.phone.LemoAccessibilityService"
        assertEquals("", enabledServices(short, lemo, false))
        assertEquals(short, enabledServices(short, lemo, true))
    }

    @Test
    fun si_ya_esta_como_se_pide_no_cambia_nada() {
        assertEquals("$talkback:$lemo", enabledServices("$talkback:$lemo", lemo, true))
        assertEquals(talkback, enabledServices(talkback, lemo, false))
        assertEquals("", enabledServices(null, lemo, false))
    }

    @Test
    fun otra_app_con_un_nombre_parecido_no_es_lemo() {
        val test = "app.lemo.prueba/app.lemo.android.phone.LemoAccessibilityService"
        assertEquals("$test:$lemo", enabledServices(test, lemo, true))
        assertEquals(test, enabledServices("$test:$lemo", lemo, false))
    }
}
