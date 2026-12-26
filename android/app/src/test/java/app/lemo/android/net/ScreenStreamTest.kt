package app.lemo.android.net

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ScreenStreamTest {

    private fun record(type: Int, data: ByteArray): ByteArray {
        val n = data.size
        return byteArrayOf(type.toByte(), (n ushr 24).toByte(), (n ushr 16).toByte(), (n ushr 8).toByte(), n.toByte()) + data
    }

    /** Entrega los bytes en trozos de `step` como mucho. */
    private class Trickle(data: ByteArray, private val step: Int) : InputStream() {
        private val inner = ByteArrayInputStream(data)
        override fun read(): Int = inner.read()
        override fun read(b: ByteArray, off: Int, len: Int): Int = inner.read(b, off, minOf(len, step))
    }

    private fun read(input: InputStream, max: Int = STREAM_MAX_RECORD): List<Pair<Int, ByteArray>> {
        val reader = RecordReader(input, max)
        val out = mutableListOf<Pair<Int, ByteArray>>()
        while (reader.next()) out.add(reader.type to reader.data.copyOf(reader.length))
        return out
    }

    private val big = ByteArray(200_000) { (it % 251).toByte() }
    private val stream = record(STREAM_FRAME, byteArrayOf(1, 2, 3)) + record(STREAM_PING, ByteArray(0)) +
        record(STREAM_FRAME, big) + record(9, byteArrayOf(4))

    @Test
    fun framesSurviveAnyChunking() {
        for (step in listOf(1, 2, 3, 4, 5, 7, 4096, stream.size)) {
            val records = read(Trickle(stream, step))
            assertEquals("trozos de $step", listOf(1, 2, 1, 9), records.map { it.first })
            assertEquals(listOf(3, 0, 200_000, 1), records.map { it.second.size })
            assertTrue(records[2].second.contentEquals(big))
        }
    }

    @Test
    fun truncatedEnd_isAnError_cleanEndIsNot() {
        assertEquals(emptyList<Pair<Int, ByteArray>>(), read(ByteArrayInputStream(ByteArray(0))))
        val one = record(STREAM_FRAME, byteArrayOf(1, 2, 3))
        for (cut in 1 until one.size) {
            val result = runCatching { read(ByteArrayInputStream(one.copyOf(cut))) }
            assertTrue("cortado en $cut", result.exceptionOrNull() is IOException)
        }
    }

    @Test
    fun tooLargeRecord_isRejected_withoutAllocating() {
        val huge = byteArrayOf(1, 0x7f, 0x7f, 0x7f, 0x7f)
        assertTrue(runCatching { read(ByteArrayInputStream(huge)) }.exceptionOrNull() is IOException)
        val over = record(STREAM_FRAME, ByteArray(101))
        assertTrue(runCatching { read(ByteArrayInputStream(over), max = 100) }.exceptionOrNull() is IOException)
        assertEquals(1, read(ByteArrayInputStream(record(STREAM_FRAME, ByteArray(100))), max = 100).size)
    }

    @Test
    fun endRecord_carriesCodeAndMessage() {
        val end = ScreenApi.endOf("""{"error":"screen_disabled","message":"Está desactivada."}""")
        assertEquals("screen_disabled", end.code)
        assertEquals("Está desactivada.", end.message)
        assertEquals("", ScreenApi.endOf("basura").code)
    }

    /** Un host de mentira que contesta `head` y `body` y, si `hold`, deja la conexión abierta. */
    private fun server(head: String, body: ByteArray, hold: Boolean, test: (LemoConnection, CountDownLatch) -> Unit) {
        val server = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
        val closed = CountDownLatch(1)
        var socket: Socket? = null
        thread(isDaemon = true) {
            runCatching {
                server.accept().also { socket = it }.use { s ->
                    val input = s.getInputStream().bufferedReader()
                    while (!input.readLine().isNullOrEmpty()) Unit
                    s.getOutputStream().apply {
                        write((head + "Connection: close\r\n\r\n").toByteArray())
                        write(body)
                        flush()
                    }
                    // Al cerrar el móvil la conexión, la lectura termina.
                    if (hold) runCatching { input.read() }
                }
            }
            closed.countDown()
        }
        val client = OkHttpClient()
        try {
            test(LemoConnection("http://127.0.0.1:${server.localPort}", "t", client), closed)
        } finally {
            socket?.close()
            server.close()
        }
    }

    private val ok = "HTTP/1.1 200 OK\r\nX-Lemo-Width: 1366\r\nX-Lemo-Height: 768\r\n"

    @Test
    fun cancelling_closesTheConnectionAtOnce() {
        server(ok, record(STREAM_FRAME, byteArrayOf(5, 6)), hold = true) { connection, closed ->
            runBlocking {
                var size = 0 to 0
                val got = ByteArrayOutputStream()
                val job = launch(Dispatchers.IO) {
                    ScreenApi.stream(connection, 5, { w, h -> size = w to h }) { _, data, length -> got.write(data, 0, length) }
                }
                withTimeout(5_000) { while (got.size() < 2) delay(10) }
                assertEquals(1366 to 768, size)
                withTimeout(3_000) { job.cancelAndJoin() }
                assertTrue("la conexión sigue abierta", closed.await(3, TimeUnit.SECONDS))
            }
        }
    }

    @Test
    fun oldHost_answers404_andEndRecordsThrow() {
        server("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n", ByteArray(0), hold = false) { connection, _ ->
            val error = runCatching { runBlocking { ScreenApi.stream(connection, 5, { _, _ -> }) { _, _, _ -> } } }.exceptionOrNull()
            assertEquals(404, (error as LemoException).status)
            assertFalse(error.unreachable)
        }
        val end = record(STREAM_END, """{"error":"replaced","message":"Otra vista."}""".toByteArray())
        server(ok, end, hold = true) { connection, _ ->
            val error = runCatching { runBlocking { ScreenApi.stream(connection, 5, { _, _ -> }) { _, _, _ -> } } }.exceptionOrNull()
            assertEquals("replaced", (error as ScreenStreamEnd).code)
        }
    }
}
