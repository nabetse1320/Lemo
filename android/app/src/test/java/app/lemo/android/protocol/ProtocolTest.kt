package app.lemo.android.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ProtocolTest {

    @Test
    fun formatFingerprint_usesUppercaseHexWithColons() {
        val bytes = ByteArray(32) { i -> (0xAB + i).toByte() }
        val fp = formatFingerprint(bytes)
        assertEquals(32 * 3 - 1, fp.length)
        assertEquals("AB:AC:AD:AE:AF:B0", fp.substring(0, 17))
        assertEquals(fp, fp.uppercase())
    }

    @Test
    fun fingerprintShort_keepsFirstSixBytes() {
        val full = (1..32).joinToString(":") { "%02X".format(it) }
        assertEquals("01:02:03:04:05:06", fingerprintShort(full))
    }

    @Test
    fun fingerprintShort_normalizesCase() {
        assertEquals("AB:CD:EF:01:23:45", fingerprintShort("ab:cd:ef:01:23:45:67:89"))
    }

    @Test
    fun normalizePairCode_removesDashesSpacesAndLowercase() {
        assertEquals("K7Q29XMA", normalizePairCode("k7q2-9xma"))
        assertEquals("K7Q29XMA", normalizePairCode("  k7q2 9xma "))
        assertEquals("", normalizePairCode("---"))
    }

    @Test
    fun parseHostAddress_defaultsToPort47821() {
        assertEquals(HostAddress("192.168.1.20", 47821), parseHostAddress("192.168.1.20"))
    }

    @Test
    fun parseHostAddress_acceptsExplicitPort() {
        assertEquals(HostAddress("192.168.1.20", 9000), parseHostAddress("192.168.1.20:9000"))
    }

    @Test
    fun parseHostAddress_ignoresSchemeAndPath() {
        assertEquals(HostAddress("lemo-pc.tail1234.ts.net", 47821), parseHostAddress("https://lemo-pc.tail1234.ts.net/"))
    }

    @Test
    fun parseHostAddress_rejectsInvalidInput() {
        assertNull(parseHostAddress(""))
        assertNull(parseHostAddress("   "))
        assertNull(parseHostAddress("192.168.1.20:99999"))
        assertNull(parseHostAddress("192.168.1.20:abc"))
        assertNull(parseHostAddress("mi portatil"))
    }

    @Test
    fun hostAddress_baseUrl_bracketsIpv6() {
        assertEquals("https://[fe80::1]:47821", HostAddress("fe80::1").baseUrl)
        assertEquals("https://192.168.1.20:47821", HostAddress("192.168.1.20").baseUrl)
    }
}
