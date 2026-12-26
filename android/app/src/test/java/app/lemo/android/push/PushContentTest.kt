package app.lemo.android.push

import app.lemo.android.protocol.AgentEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

/** Avisos cifrados por src/host/push/hub.ts con la clave de 32 bytes a 7, para el dispositivo «movil». */
class PushContentTest {
    private val key = Base64.getEncoder().encodeToString(ByteArray(32) { 7 })
    private val reply =
        "Bs3OmKU3QcUV2SzmXyHOhhWSSKBYHVcNV54vhzd/nxSjQjuZ8F2N25iccfDaJ3alg6+EwVufOVUxCHKjpQ3cTcvugTaOIdy6GzcYXGz9xpucOp2NvjpUOjWsrM2T814NIRKTFbWVq0vBdjqSzKOuvBvFU8+5YTymWQ68YTMXIgRhLTvc98DpL8K3ExrieFko7RjAS6w6laKnWF1jyY4="
    private val form =
        "2Lrv7QMyXSMA35JykBp+Iygw3+fKsv1+PZMYPYmQfeNCrsIhi2DZWskbU+lNIBJlPJkrYt3O4wlIhevRuAhoYV/kM3E5NR6tQyeZK2H9KbL6zAWs7y+D7TSnd1Z6wffJRQFxGMAsW/xuU9LjjJVnyPIV9b2X7JBEULrx0XWxXPqyn/gj/mb6Ywj2WhJCpE3j/q9MiG/1cjWk8OARBgt59pn4zC8MoO9blaSB/+Ima5MEXWEtkmtykdSJgtpd/cqhZnPXAhNpAjiBsA=="

    @Test
    fun opensWhatTheHostSealed() {
        val content = openPush(reply, key, "movil")!!
        assertEquals("Copia de fotos", content.title)
        assertEquals("s1", content.live.sessionId)
        assertEquals(1766600000000L, content.live.at)
        assertEquals(AgentEvent.MessageDone("Listo: copié 3 fotos 📷"), content.live.event)

        val request = openPush(form, key, "movil")!!.live.event as AgentEvent.SecureFormRequest
        assertEquals("f1", request.form.id)
        assertEquals("Acceso al banco", request.form.title)
        assertTrue(request.form.fields.isEmpty())
    }

    @Test
    fun rejectsOtherKeysOtherPhonesAndDamage() {
        assertNull(openPush(reply, newPushKey(), "movil"))
        assertNull(openPush(reply, key, "otro"))
        assertNull(openPush(reply.replaceRange(40, 41, if (reply[40] == 'A') "B" else "A"), key, "movil"))
        assertNull(openPush("", key, "movil"))
        assertNull(openPush(reply, "", "movil"))
    }

    @Test
    fun keysAreRandom_andOfTheRightSize() {
        assertEquals(32, Base64.getDecoder().decode(newPushKey()).size)
        assertNotEquals(newPushKey(), newPushKey())
    }
}
