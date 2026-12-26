package app.lemo.android.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class SnippetTest {

    @Test
    fun removesHeadingsBoldAndCode() {
        assertEquals(
            "…Resumen El total es 40 usa npm run build y listo…",
            cleanSnippet("…## Resumen El **total** es 40 usa ```bash npm run build``` y `listo`…", "total"),
        )
        assertEquals("Informe de marzo", cleanSnippet("# Informe de **marzo**", "marzo"))
        assertEquals("una cita", cleanSnippet("> una cita", "cita"))
    }

    @Test
    fun linksKeepTheirText_evenIfTheSnippetCutTheAddress() {
        assertEquals("mira la guía aquí", cleanSnippet("mira [la guía](https://ejemplo.com/a) aquí", "guia"))
        assertEquals("mira la guía…", cleanSnippet("mira [la guía](https://ejemplo.co…", "guía"))
    }

    @Test
    fun whatIsNotMarkdownStays() {
        val text = "C# y F#, 3 > 2, la #1, mi_variable y __init__"
        assertEquals(text, cleanSnippet(text, "init"))
    }

    @Test
    fun searchingForAMark_showsTheTextAsIs() {
        assertEquals("usa **negrita** aquí", cleanSnippet("usa **negrita** aquí", "**neg"))
        assertEquals("en https://ejemplo.com [web](https://x.co/ruta)", cleanSnippet("en https://ejemplo.com [web](https://x.co/ruta)", "x.co/ruta"))
    }
}
