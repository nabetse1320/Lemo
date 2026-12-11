package app.lemo.android.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PairLinkTest {

    private val fp = "AB".repeat(32)

    private fun link(
        v: String = "1",
        n: String = "Portatil%20de%20Dan",
        a: String = "192.168.1.20,100.101.102.103",
        p: String = "47821",
        c: String = "k7q2-9xma",
        f: String = fp,
    ) = "lemo://pair?v=$v&n=$n&a=$a&p=$p&c=$c&f=$f"

    @Test
    fun parsesValidLink() {
        val parsed = parsePairLink(link())
        assertEquals(
            PairLink(
                hostName = "Portatil de Dan",
                addresses = listOf("192.168.1.20", "100.101.102.103"),
                port = 47821,
                code = "K7Q29XMA",
                fingerprintHex = fp,
            ),
            parsed,
        )
    }

    @Test
    fun acceptsSchemeInAnyCaseAndSurroundingSpaces() {
        assertEquals(PairLink("PC", listOf("10.0.0.2"), 1, "ABCDEFGH", fp), parsePairLink("  LEMO://pair?v=1&n=PC&a=10.0.0.2&p=1&c=abcdefgh&f=$fp  "))
    }

    @Test
    fun normalizesLowercaseFingerprintAndCodeWithDash() {
        val parsed = parsePairLink(link(f = fp.lowercase(), c = "ab12-cd34"))
        assertEquals(fp, parsed?.fingerprintHex)
        assertEquals("AB12CD34", parsed?.code)
    }

    @Test
    fun decodesPercentEncodedHostName() {
        assertEquals("Lemo & Co +1", parsePairLink(link(n = "Lemo%20%26%20Co%20%2B1"))?.hostName)
    }

    @Test
    fun acceptsUpToEightAddresses() {
        val eight = (1..8).joinToString(",") { "10.0.0.$it" }
        assertEquals(8, parsePairLink(link(a = eight))?.addresses?.size)
    }

    @Test
    fun removesDuplicateAddresses() {
        assertEquals(listOf("10.0.0.1"), parsePairLink(link(a = "10.0.0.1,10.0.0.1"))?.addresses)
    }

    @Test
    fun rejectsWrongVersion() {
        assertNull(parsePairLink(link(v = "2")))
        assertNull(parsePairLink(link(v = "")))
    }

    @Test
    fun rejectsOtherSchemesAndHosts() {
        assertNull(parsePairLink("https://lemo.famii.co/pair?v=1"))
        assertNull(parsePairLink("lemo://other?v=1&n=PC&a=10.0.0.2&p=1&c=ABCDEFGH&f=$fp"))
        assertNull(parsePairLink("hola"))
        assertNull(parsePairLink(""))
    }

    @Test
    fun rejectsMissingFields() {
        assertNull(parsePairLink("lemo://pair?v=1&a=10.0.0.2&p=1&c=ABCDEFGH&f=$fp"))
        assertNull(parsePairLink("lemo://pair?v=1&n=PC&p=1&c=ABCDEFGH&f=$fp"))
        assertNull(parsePairLink("lemo://pair?v=1&n=PC&a=10.0.0.2&c=ABCDEFGH&f=$fp"))
        assertNull(parsePairLink("lemo://pair?v=1&n=PC&a=10.0.0.2&p=1&f=$fp"))
        assertNull(parsePairLink("lemo://pair?v=1&n=PC&a=10.0.0.2&p=1&c=ABCDEFGH"))
    }

    @Test
    fun rejectsBlankHostName() {
        assertNull(parsePairLink(link(n = "")))
        assertNull(parsePairLink(link(n = "%20%20")))
    }

    @Test
    fun rejectsBadAddresses() {
        assertNull(parsePairLink(link(a = "")))
        assertNull(parsePairLink(link(a = "256.1.1.1")))
        assertNull(parsePairLink(link(a = "192.168.1")))
        assertNull(parsePairLink(link(a = "192.168.01.1")))
        assertNull(parsePairLink(link(a = "lemo-pc.local")))
        assertNull(parsePairLink(link(a = "10.0.0.1,,10.0.0.2")))
        assertNull(parsePairLink(link(a = "10.0.0.1:47821")))
    }

    @Test
    fun rejectsMoreThanEightAddresses() {
        val nine = (1..9).joinToString(",") { "10.0.0.$it" }
        assertNull(parsePairLink(link(a = nine)))
    }

    @Test
    fun rejectsBadPorts() {
        assertNull(parsePairLink(link(p = "0")))
        assertNull(parsePairLink(link(p = "65536")))
        assertNull(parsePairLink(link(p = "-1")))
        assertNull(parsePairLink(link(p = "abc")))
        assertNull(parsePairLink(link(p = "")))
        assertEquals(65535, parsePairLink(link(p = "65535"))?.port)
    }

    @Test
    fun rejectsCodeWithWrongLength() {
        assertNull(parsePairLink(link(c = "K7Q2-9XM")))
        assertNull(parsePairLink(link(c = "K7Q2-9XMAA")))
        assertNull(parsePairLink(link(c = "")))
    }

    @Test
    fun rejectsBadFingerprint() {
        assertNull(parsePairLink(link(f = "AB".repeat(31))))
        assertNull(parsePairLink(link(f = "AB".repeat(33))))
        assertNull(parsePairLink(link(f = "ZZ".repeat(32))))
        assertNull(parsePairLink(link(f = "")))
        // Con dos puntos no es el formato del enlace (se pasan sin ":" desde el PC).
        assertNull(parsePairLink(link(f = fp.chunked(2).joinToString(":"))))
    }

    @Test
    fun rejectsRepeatedParameters() {
        assertNull(parsePairLink(link() + "&p=1"))
    }

    @Test
    fun rejectsBrokenPercentEncoding() {
        assertNull(parsePairLink(link(n = "%zz")))
    }

    @Test
    fun isIpv4_acceptsOnlyDottedDecimal() {
        assertEquals(true, isIpv4("0.0.0.0"))
        assertEquals(true, isIpv4("255.255.255.255"))
        assertEquals(true, isIpv4("100.64.0.1"))
        assertEquals(false, isIpv4("256.0.0.1"))
        assertEquals(false, isIpv4("1.2.3.4.5"))
        assertEquals(false, isIpv4("1.2.3.04"))
        assertEquals(false, isIpv4("fe80::1"))
        assertEquals(false, isIpv4(""))
    }

    @Test
    fun normalizeFingerprint_keepsOnlyUppercaseHex() {
        assertEquals("ABCDEF0123", normalizeFingerprint("ab:cd:ef:01:23"))
        assertEquals("", normalizeFingerprint("::"))
    }
}
