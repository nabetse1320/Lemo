package app.lemo.android.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class HomePartsTest {
    @Test
    fun theEmojiOfATitleGoesApart() {
        assertEquals("📋" to "Viaje a Roma", splitEmoji("📋 Viaje a Roma"))
        assertEquals(null to "Viaje a Roma", splitEmoji("Viaje a Roma"))
        assertEquals(null to "📋", splitEmoji("📋"))
        assertEquals(null to "3 recetas", splitEmoji("3 recetas"))
    }

    @Test
    fun greetsByTheHour() {
        assertEquals(listOf("Buenas noches", "Buenos días", "Buenas tardes", "Buenas noches"), listOf(4, 5, 12, 19).map(::greeting))
    }
}
