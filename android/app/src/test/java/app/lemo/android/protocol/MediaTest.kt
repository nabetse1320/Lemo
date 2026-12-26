package app.lemo.android.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MediaTest {
    private fun file(name: String, mime: String? = null, machine: String = "host", id: String = name) =
        SharedFile(id = id, name = name, path = "/x/$name", machine = machine, mime = mime)

    @Test
    fun elTipoMandaSobreLaExtension() {
        assertEquals(MediaKind.Image, mediaKind(file("foto.bin", "image/png")))
        assertEquals(MediaKind.Video, mediaKind(file("clip", "video/webm")))
        // El portátil dice qué es: un «.png» que no lo es no tiene vista previa.
        assertNull(mediaKind(file("trampa.png", "text/html")))
        assertNull(mediaKind(file("dibujo.png", "image/svg+xml")))
    }

    @Test
    fun sinTipoSeMiraLaExtension() {
        assertEquals(MediaKind.Image, mediaKind(file("Foto.JPG")))
        assertEquals(MediaKind.Video, mediaKind(file("grabacion.mkv")))
        assertNull(mediaKind(file("vector.svg")))
        assertNull(mediaKind(file("informe.pdf")))
        assertNull(mediaKind(file("sin-extension")))
        // Del PC no hay miniatura en el móvil.
        assertNull(mediaKind(file("foto.png", machine = "pc")))
    }

    @Test
    fun soloLasImagenesSeguidasSeAgrupan() {
        val files = listOf(file("1.png"), file("2.png"), file("a.pdf"), file("b.zip"), file("3.png"), file("v.mp4"), file("4.png"), file("5.png"))
        assertEquals(
            listOf(listOf("1.png", "2.png"), listOf("a.pdf"), listOf("b.zip"), listOf("3.png"), listOf("v.mp4"), listOf("4.png", "5.png")),
            groupFiles(files).map { group -> group.map { it.name } },
        )
        assertEquals(emptyList<List<SharedFile>>(), groupFiles(emptyList()))
    }

    @Test
    fun huecoAcotadoYConValorSiFaltanMedidas() {
        assertEquals(2f, mediaAspect(1000, 500), 0.001f)
        assertEquals(0.45f, mediaAspect(1080, 2400), 0.001f)
        assertEquals(0.42f, mediaAspect(100, 4000), 0.001f)
        assertEquals(2.4f, mediaAspect(4000, 100), 0.001f)
        assertEquals(1.6f, mediaAspect(null, 500), 0.001f)
        assertEquals(1.6f, mediaAspect(0, 0), 0.001f)
    }

    @Test
    fun duracionLegible() {
        assertEquals("0:00", formatDuration(0))
        assertEquals("0:07", formatDuration(7))
        assertEquals("3:25", formatDuration(205))
        assertEquals("1:02:03", formatDuration(3723))
        assertEquals("0:00", formatDuration(-4))
    }

    @Test
    fun seDecodificaReducido() {
        assertEquals(1, sampleSize(800, 600, 960))
        assertEquals(2, sampleSize(1920, 1080, 960))
        assertEquals(8, sampleSize(1000, 6000, 960))
    }

    @Test
    fun laCacheBorraLoQueHaceMasQueNoSeUsa() {
        val files = listOf(CachedFile("vieja", 40, 1), CachedFile("media", 40, 2), CachedFile("nueva", 40, 3))
        assertEquals(emptyList<String>(), cacheEviction(files, 200))
        assertEquals(listOf("vieja"), cacheEviction(files, 100))
        assertEquals(listOf("vieja", "media"), cacheEviction(files, 50))
        // La recién escrita se queda aunque sola ya pase del tope.
        assertEquals(listOf("media", "nueva"), cacheEviction(files, 10, keep = "vieja"))
    }

    @Test
    fun archivosDeUnPortatilAnteriorYDeUnoNuevo() {
        val old = LemoJson.decodeFromString(SharedFile.serializer(), """{"id":"a","name":"x.png","size":1,"machine":"host","path":"/x.png"}""")
        assertNull(old.mime)
        assertNull(old.width)
        assertNull(old.caption)
        val new = LemoJson.decodeFromString(
            SharedFile.serializer(),
            """{"id":"a","name":"x.png","path":"/x.png","mime":"image/png","width":3,"height":2,"caption":"El resultado","otro":1}""",
        )
        assertEquals("image/png", new.mime)
        assertEquals(3, new.width)
        assertEquals("El resultado", new.caption)
        // Lo que guarda el historial del móvil vuelve igual.
        assertEquals(new, LemoJson.decodeFromString(SharedFile.serializer(), LemoJson.encodeToString(SharedFile.serializer(), new)))
    }
}
