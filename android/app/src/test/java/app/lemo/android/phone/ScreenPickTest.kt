package app.lemo.android.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ScreenPickTest {
    private class Box(
        val name: String,
        val l: Int, val t: Int, val r: Int, val b: Int,
        val taps: Boolean = false,
        override val visible: Boolean = true,
        val inner: List<Box> = emptyList(),
    ) : ScreenNode<Box> {
        var asked = 0
        override fun contains(x: Int, y: Int) = x in l until r && y in t until b
        override fun kids(): List<Box> { asked++; return inner }
    }

    private fun Box.at(x: Int, y: Int) = pickAt(this, x, y) { it.taps }?.name

    @Test
    fun el_texto_de_una_fila_toca_la_fila() {
        val row = Box("fila", 0, 100, 1000, 200, taps = true, inner = listOf(Box("texto", 50, 120, 400, 180)))
        val root = Box("raíz", 0, 0, 1000, 2000, inner = listOf(row))
        assertEquals("fila", root.at(100, 150))
        assertNull(root.at(100, 500))
    }

    @Test
    fun gana_lo_de_dentro_y_lo_que_esta_encima() {
        val switch = Box("interruptor", 800, 100, 1000, 200, taps = true)
        val row = Box("fila", 0, 100, 1000, 200, taps = true, inner = listOf(switch))
        val fab = Box("botón flotante", 700, 50, 900, 160, taps = true)
        val root = Box("raíz", 0, 0, 1000, 2000, inner = listOf(row, fab))
        assertEquals("botón flotante", root.at(850, 120))
        assertEquals("interruptor", root.at(950, 120))
        assertEquals("fila", root.at(300, 120))
    }

    @Test
    fun una_capa_que_no_se_toca_deja_pasar_el_toque() {
        val button = Box("botón", 0, 0, 100, 100, taps = true)
        val layer = Box("capa de avisos", 0, 0, 1000, 2000)
        assertEquals("botón", Box("raíz", 0, 0, 1000, 2000, inner = listOf(button, layer)).at(50, 50))
    }

    @Test
    fun lo_invisible_no_cuenta() {
        val hidden = Box("oculto", 0, 0, 100, 100, taps = true, visible = false)
        val below = Box("de debajo", 0, 0, 100, 100, taps = true)
        assertEquals("de debajo", Box("raíz", 0, 0, 1000, 2000, inner = listOf(below, hidden)).at(50, 50))
    }

    @Test
    fun encuentra_lo_que_se_sale_de_su_padre() {
        val link = Box("enlace", 500, 500, 600, 600, taps = true)
        val parent = Box("bloque", 0, 0, 100, 100, inner = listOf(link))
        assertEquals("enlace", Box("raíz", 0, 0, 1000, 2000, inner = listOf(parent)).at(550, 550))
    }

    @Test
    fun una_pagina_enorme_no_se_recorre_entera() {
        val leaves = List(20_000) { Box("hoja", 0, 0, 10, 10) }
        val root = Box("raíz", 0, 0, 1000, 2000, inner = leaves)
        assertNull(root.at(5, 5))
        assertTrue(leaves.sumOf { it.asked } <= 6000)
    }

    @Test
    fun el_dedo_hacia_arriba_baja_por_la_pagina() {
        assertEquals(ScrollWay.Down, scrollWay(500f, 1500f, 510f, 400f))
        assertEquals(ScrollWay.Up, scrollWay(500f, 400f, 500f, 1500f))
        assertEquals(ScrollWay.Right, scrollWay(900f, 500f, 100f, 520f))
        assertEquals(ScrollWay.Left, scrollWay(100f, 500f, 900f, 520f))
        assertNull(scrollWay(500f, 500f, 510f, 495f))
        assertEquals(ScrollWay.Up, ScrollWay.Down.opposite)
        assertEquals(ScrollWay.Right, ScrollWay.Left.opposite)
    }

    @Test
    fun una_barra_queda_donde_se_suelta_el_dedo() {
        assertEquals(50f, sliderValue(550f, 100, 1000, 0f, 100f), 0.01f)
        assertEquals(0f, sliderValue(20f, 100, 1000, 0f, 100f), 0.01f)
        assertEquals(15f, sliderValue(2000f, 100, 1000, 5f, 15f), 0.01f)
        assertEquals(75f, sliderValue(325f, 100, 1000, 0f, 100f, rtl = true), 0.01f)
        assertEquals(3f, sliderValue(50f, 100, 100, 3f, 9f), 0.01f)
    }

    @Test
    fun el_control_necesita_el_interruptor_y_el_permiso() {
        assertTrue(PhoneMode.State(controlWanted = true, accessibility = true).control)
        assertTrue(!PhoneMode.State(controlWanted = false, accessibility = true).control)
        assertTrue(!PhoneMode.State(controlWanted = true, accessibility = false).control)
    }
}
