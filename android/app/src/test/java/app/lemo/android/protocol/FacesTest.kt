package app.lemo.android.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Los valores son los que da el PC (src/shared/faces.ts): el mismo bot se ve igual en los dos. */
class FacesTest {
    @Test
    fun theColorsAreTheSameAsOnThePc() {
        val teal = facePalette("#0D9488")
        assertEquals(
            FacePalette("#d3ecea", "#6ebfb8", "#0f857d", "#42aca2", "#117472", "#126367", "#0d9488", "#7ac4be", "#c5e5e2", "#0b2839", "#070f19"),
            teal,
        )
        assertEquals("#411a1b", facePalette("#ea580c").screenTop)
        assertEquals(facePalette(LEMO_COLOR), facePalette("azul"))
    }

    @Test
    fun aBotWithoutFaceGetsTheSameAsOnThePc() {
        assertEquals("corona", faceFor(Bot(id = "bot-abc123")))
        assertEquals("cascos", faceFor(Bot(id = "bot-zzz999")))
        assertEquals("conejo", faceFor(Bot(id = "bot-k3m9qa", face = "marciano")))
        assertEquals("gato", faceFor(Bot(id = "bot-abc123", face = "gato")))
    }

    @Test
    fun aNewOneGetsTheLeastUsedFaceButNeverLemos() {
        assertNotEquals(LEMO_FACE, freeBotFace(emptyList()))
        val all = FACES.drop(1).map { Bot(id = "bot-aaaaaa", face = it.id) }
        assertEquals("oso", freeBotFace(all.filter { it.face != "oso" }))
    }

    @Test
    fun knowsWhoseConversationItIs() {
        assertEquals("bot-abc123", botIn("bot-abc123"))
        for (id in listOf(null, "", MAIN_ID, "20261225-101010-abcd")) assertNull(botIn(id))
    }
}
