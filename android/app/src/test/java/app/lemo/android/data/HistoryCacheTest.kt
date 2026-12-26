package app.lemo.android.data

import app.lemo.android.protocol.AgentBotsResponse
import app.lemo.android.protocol.AgentSessionsResponse
import app.lemo.android.protocol.Bot
import app.lemo.android.protocol.BotEntry
import app.lemo.android.protocol.Group
import app.lemo.android.protocol.GroupEntry
import app.lemo.android.protocol.SessionDetail
import app.lemo.android.protocol.SessionSummary
import app.lemo.android.protocol.SessionTurn
import java.io.File
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class HistoryCacheTest {

    private val dir: File = Files.createTempDirectory("historial").toFile()

    @After
    fun tearDown() {
        dir.deleteRecursively()
    }

    // Un «cifrado» de juguete: basta para ver que nada se guarda en claro y que lo dañado se ignora.
    private fun cache(maxSessions: Int = 3, maxBytes: Long = 100_000, maxEntry: Long = 10_000) = HistoryCache(
        dir,
        seal = { bytes -> byteArrayOf(7) + bytes.map { (it.toInt() xor 0x5A).toByte() }.toByteArray() },
        open = { bytes ->
            if (bytes.firstOrNull() == 7.toByte()) bytes.drop(1).map { (it.toInt() xor 0x5A).toByte() }.toByteArray() else null
        },
        maxSessions = maxSessions,
        maxBytes = maxBytes,
        maxEntryBytes = maxEntry,
    )

    private fun conversation(id: String, updatedAt: Long, text: String = "hola") =
        CachedConversation(SessionDetail(id, title = "t-$id", updatedAt = updatedAt, messages = listOf(SessionTurn("user", text, updatedAt))))

    private fun summary(id: String, updatedAt: Long) = SessionSummary(id, updatedAt = updatedAt)

    @Test
    fun survivesReopeningAndNeverStoresPlainText() {
        cache().write("h", conversation("a", 1, "secreto"))
        cache().saveSessions("h", AgentSessionsResponse(listOf(summary("a", 1))))
        assertEquals("secreto", cache().read("h", "a")!!.detail.messages[0].text)
        assertEquals(1, cache().sessions("h").size)
        assertFalse(dir.listFiles()!!.any { it.readText().contains("secreto") })
    }

    @Test
    fun dropsTheLeastRecentlyUsedByCountAndSize() {
        val c = cache()
        (1..4).forEach { c.write("h", conversation("s$it", it.toLong())) }
        assertEquals(listOf("s4", "s3", "s2"), c.ids("h"))
        // Abrirla la protege.
        c.touch("h", "s2", 100)
        c.write("h", conversation("s5", 5))
        assertEquals(listOf("s2", "s5", "s4"), c.ids("h"))
        assertFalse(File(dir, "s3.conv").exists())

        c.clear()
        val small = cache(maxSessions = 10, maxBytes = 700)
        (1..10).forEach { small.write("h", conversation("s$it", it.toLong(), "x".repeat(100))) }
        val kept = small.ids("h")
        assertEquals("s10", kept.first())
        assert(kept.size in 1..4) { kept }
        assert(dir.listFiles()!!.filter { it.name.endsWith(".conv") }.sumOf { it.length() } <= 700)
    }

    @Test
    fun oneThatDoesNotFitIsRemovedAndNotFetchedAgain() {
        val c = cache(maxEntry = 500)
        c.saveSessions("h", AgentSessionsResponse(listOf(summary("a", 2))))
        c.write("h", conversation("a", 1))
        c.write("h", conversation("a", 2, "x".repeat(1_000)))
        assertNull(c.read("h", "a"))
        assertEquals(emptyList<String>(), c.missing("h"))
    }

    @Test
    fun missingListsNewAndChangedOnly() {
        val c = cache(maxSessions = 10)
        c.saveSessions("h", AgentSessionsResponse(listOf(summary("old", 1), summary("same", 2), summary("changed", 9), summary("new", 5))))
        c.write("h", conversation("same", 2))
        c.write("h", conversation("changed", 3))
        assertEquals(listOf("changed", "new", "old"), c.missing("h"))
        assertEquals(listOf("changed", "new"), c.missing("h", recent = 2))
    }

    @Test
    fun whatTheHostNoLongerListsIsDeleted() {
        val c = cache()
        c.saveSessions("h", AgentSessionsResponse(listOf(summary("a", 1), summary("b", 2))))
        c.write("h", conversation("a", 1))
        c.write("h", conversation("b", 2))
        c.saveSessions("h", AgentSessionsResponse(listOf(summary("b", 2))))
        assertNull(c.read("h", "a"))
        assertFalse(File(dir, "a.conv").exists())
        c.remove("h", "b")
        assertEquals(emptyList<SessionSummary>(), c.sessions("h"))
        assertFalse(File(dir, "b.conv").exists())
    }

    @Test
    fun aPageOnlyRulesItsOwnStretch() {
        val c = cache(maxSessions = 10)
        c.saveSessions("h", AgentSessionsResponse((1..6).map { summary("s$it", it.toLong()) }))
        (1..6).forEach { c.write("h", conversation("s$it", it.toLong())) }
        // s5 se borró en el portátil; lo anterior a s4 no venía en la página.
        c.saveSessions("h", AgentSessionsResponse(listOf(summary("s6", 6), summary("s4", 4)), next = "4.s4"))
        assertEquals(listOf("s6", "s4", "s3", "s2", "s1"), c.sessions("h").map { it.id })
        assertNull(c.read("h", "s5"))
        assertNotNull(c.read("h", "s1"))
        // La última página sí llega hasta el final.
        c.saveSessions("h", AgentSessionsResponse(listOf(summary("s2", 2))), before = "4.s4")
        assertEquals(listOf("s6", "s4", "s2"), c.sessions("h").map { it.id })
        assertNull(c.read("h", "s1"))
        assertNotNull(c.read("h", "s6"))
    }

    @Test
    fun damagedFilesAreIgnored() {
        cache().write("h", conversation("a", 1))
        File(dir, "a.conv").writeText("basura")
        assertNull(cache().read("h", "a"))
        File(dir, "indice.bin").writeText("basura")
        val again = cache()
        assertEquals(emptyList<SessionSummary>(), again.sessions("h"))
        again.write("h", conversation("b", 1))
        assertNotNull(cache().read("h", "b"))
    }

    @Test
    fun anotherHostStartsEmptyAndBadIdsAreRejected() {
        val c = cache()
        c.write("h", conversation("a", 1))
        c.write("h", conversation("../fuera", 2))
        assertEquals(listOf("a"), c.ids("h"))
        assertNull(c.read("otro", "a"))
        assertFalse(File(dir, "a.conv").exists())
        c.write("h", conversation("a", 1))
        c.clear()
        assertEquals(0, dir.listFiles()!!.size)
    }

    @Test
    fun botsHaveTheirOwnList() {
        val c = cache(maxSessions = 5)
        fun bot(id: String, at: Long, messages: Int = 1) = BotEntry(Bot(id = id, name = id), summary(id, at).copy(messageCount = messages))
        assertNull(c.bots("h"))
        c.saveBots("h", AgentBotsResponse(listOf(bot("bot-aaaaaa", 5), bot("bot-bbbbbb", 7), bot("bot-cccccc", 9, messages = 0))))
        c.write("h", conversation("bot-aaaaaa", 5))
        c.write("h", conversation("a", 4))
        // La lista de conversaciones, completa, no sabe de ellos y no los borra.
        c.saveSessions("h", AgentSessionsResponse(listOf(summary("a", 4))))
        assertEquals(setOf("a", "bot-aaaaaa"), c.ids("h").toSet())
        assertEquals("los que faltan, sin los que están por estrenar", listOf("bot-bbbbbb"), c.missing("h"))
        // Al revés, lo mismo.
        c.saveBots("h", AgentBotsResponse(listOf(bot("bot-bbbbbb", 7))))
        assertEquals(listOf("a"), c.ids("h"))
        c.remove("h", "bot-bbbbbb")
        assertEquals(AgentBotsResponse(), c.bots("h"))
        c.saveBots("h", null)
        assertNull("un portátil anterior no los tiene", cache().bots("h"))
    }

    @Test
    fun groupsGoWithTheBots() {
        val c = cache(maxSessions = 5)
        fun group(id: String, at: Long, messages: Int = 1) = GroupEntry(Group(id = id, name = id), summary(id, at).copy(messageCount = messages))
        val all = listOf(group("grupo-aaaaaa", 5), group("grupo-bbbbbb", 7), group("grupo-cccccc", 9, messages = 0))
        c.saveBots("h", AgentBotsResponse(emptyList(), all))
        assertEquals(all, cache().bots("h")?.groups)
        c.write("h", conversation("grupo-aaaaaa", 5))
        c.saveSessions("h", AgentSessionsResponse(emptyList()))
        assertEquals(listOf("grupo-aaaaaa"), c.ids("h"))
        assertEquals(listOf("grupo-bbbbbb"), c.missing("h"))
        c.remove("h", "grupo-bbbbbb")
        assertEquals(listOf("grupo-aaaaaa", "grupo-cccccc"), c.bots("h")?.groups?.map { it.group.id })
        c.saveBots("h", AgentBotsResponse())
        assertEquals(emptyList<String>(), c.ids("h"))
        assertNull("un portátil con bots, pero sin grupos", c.bots("h")?.groups)
    }
}
