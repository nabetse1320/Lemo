package app.lemo.android.ui

import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Test

class FieldTextTest {

    /** La verdad (como ChatUi.input en el ViewModel) y el campo que la pinta. */
    private class Harness(initial: String = "", transform: (String) -> String = { it }) {
        val source = MutableStateFlow(initial)
        val sent = mutableListOf<String>()
        val shown = mutableListOf<String>()
        val field = FieldSync(
            initial = FieldText(initial),
            text = { it.text },
            adopt = ::adoptText,
            current = { source.value },
            onChange = { sent.add(it); source.value = transform(it) },
            show = { shown.add(it.text) },
        )

        /** Teclea como lo haría el teclado: sobre lo que se ve y con el cursor donde esté. */
        fun type(chars: String) {
            for (c in chars) {
                val v = field.value
                val next = v.text.substring(0, v.start) + c + v.text.substring(v.end)
                field.edit(FieldText(next, v.start + 1))
                // El flujo avisa tarde y varias veces: ninguna puede pisar lo escrito.
                field.sync()
            }
        }

        /** Lo que se enviaría es lo que se ve. */
        fun assertSeen(text: String, cursor: Int = text.length) {
            assertEquals(text, field.value.text)
            assertEquals(text, source.value)
            assertEquals(cursor, field.value.start)
        }
    }

    @Test
    fun typingFast_keepsEveryLetterInOrder() {
        val h = Harness()
        h.type("comparte el informe")
        h.assertSeen("comparte el informe")
    }

    @Test
    fun lateNotifications_neverRestoreAnOldValue() {
        val h = Harness()
        h.field.edit(FieldText("c"))
        h.field.edit(FieldText("co"))
        h.field.edit(FieldText("com"))
        // Llega ahora el aviso del primer cambio: se mira el valor actual, no el que avisó.
        h.field.sync()
        h.assertSeen("com")
    }

    @Test
    fun sending_empties_andTypingGoesOn() {
        val h = Harness()
        h.type("hola")
        h.source.value = ""
        h.field.sync()
        h.assertSeen("")
        h.type("adiós")
        h.assertSeen("adiós")
    }

    @Test
    fun emptyingBackToAValueAlreadyTyped_stillApplies() {
        // El usuario borró todo (""), escribió y entonces se envió: "" no es un eco.
        val h = Harness()
        h.type("h")
        h.field.edit(FieldText(""))
        h.type("ho")
        h.source.value = ""
        h.field.sync()
        h.assertSeen("")
    }

    @Test
    fun failedSend_returnsTheText() {
        val h = Harness()
        h.type("no llegó")
        h.source.value = ""
        h.field.sync()
        h.source.value = "no llegó"
        h.field.sync()
        h.assertSeen("no llegó")
    }

    @Test
    fun otherConversation_showsItsDraft_withTheCursorAtTheEnd() {
        val h = Harness()
        h.type("para la primera")
        h.field.edit(FieldText("para la primera", 3))
        h.source.value = "borrador de la segunda"
        h.field.sync()
        h.assertSeen("borrador de la segunda")
    }

    @Test
    fun dictation_andSharedText_getIn() {
        val h = Harness()
        h.type("Apunta:")
        for (partial in listOf("Apunta: comprar", "Apunta: comprar pan", "Apunta: comprar pan y leche")) {
            h.source.value = partial
            h.field.sync()
            h.assertSeen(partial)
        }
        h.source.value = h.source.value + "\nhttps://ejemplo.com"
        h.field.sync()
        h.assertSeen("Apunta: comprar pan y leche\nhttps://ejemplo.com")
    }

    @Test
    fun severalChangesMergedByTheFlow_onlyTheLastOneMatters() {
        val h = Harness()
        h.type("x")
        h.source.value = ""
        h.source.value = "otro borrador"
        h.field.sync()
        h.assertSeen("otro borrador")
    }

    @Test
    fun uppercasedCode_keepsTheCursorInTheMiddle() {
        val h = Harness(transform = { it.uppercase().take(8) })
        h.type("abcd")
        h.field.edit(FieldText("ABCD", 2))
        h.type("x")
        h.assertSeen("ABXCD", 3)
    }

    @Test
    fun maximumLength_isWhatIsSeen() {
        val h = Harness(transform = { it.take(3) })
        h.type("abcdef")
        h.assertSeen("abc")
    }

    @Test
    fun movingTheCursor_doesNotNotify() {
        val h = Harness("hola")
        h.field.edit(FieldText("hola", 1))
        h.field.edit(FieldText("hola", 0, 4))
        assertEquals(emptyList<String>(), h.sent)
        assertEquals(0, h.field.value.start)
        assertEquals(4, h.field.value.end)
    }

    @Test
    fun syncWithoutChanges_keepsCursorAndShowsNothing() {
        val h = Harness("hola")
        h.field.edit(FieldText("hola", 2))
        h.shown.clear()
        h.field.sync()
        assertEquals(emptyList<String>(), h.shown)
        assertEquals(2, h.field.value.start)
    }
}
