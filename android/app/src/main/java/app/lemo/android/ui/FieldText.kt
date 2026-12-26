package app.lemo.android.ui

// Campos de texto cuya verdad vive en un StateFlow. El campo pinta su propio estado, al momento: si
// pintara la copia que vuelve del flujo, en un móvil lento una copia vieja pisaría lo recién escrito
// («comparte el informe» acababa en «ocompp»). Del flujo solo se mira su valor ACTUAL, que cambia
// dentro del mismo onValueChange: así, lo que difiera de lo que se ve es siempre un cambio de fuera
// (envío, borrador, dictado…) y no hace falta adivinar qué es eco de lo propio. Puro: se prueba en la JVM.

/** Texto y selección de un campo, sin nada de Compose. */
data class FieldText(val text: String, val start: Int = text.length, val end: Int = start)

/**
 * El campo adopta un texto que viene de fuera: el cursor va al final, salvo si solo cambiaron las
 * mayúsculas (el código de emparejamiento), que se queda donde estaba.
 */
fun adoptText(shown: FieldText, current: String): FieldText =
    if (current.length == shown.text.length && current.equals(shown.text, ignoreCase = true)) {
        shown.copy(text = current)
    } else {
        FieldText(current)
    }

/**
 * Reconciliación de un campo con su verdad. `V` es lo que pinta el campo (TextFieldValue en la app).
 * Todo en el hilo principal.
 */
class FieldSync<V>(
    initial: V,
    private val text: (V) -> String,
    private val adopt: (V, String) -> V,
    private val current: () -> String,
    private val onChange: (String) -> Unit,
    private val show: (V) -> Unit = {},
) {
    var value: V = initial
        private set

    /** El usuario escribió o movió el cursor. */
    fun edit(next: V) {
        val changed = text(next) != text(value)
        put(next)
        if (!changed) return
        onChange(text(next))
        // La verdad puede haberlo cambiado al guardarlo (mayúsculas, longitud máxima).
        sync()
    }

    /** La verdad pudo cambiar: lo que se ve debe ser siempre lo que se enviaría. */
    fun sync() {
        val now = current()
        if (now != text(value)) put(adopt(value, now))
    }

    private fun put(next: V) {
        value = next
        show(next)
    }
}
