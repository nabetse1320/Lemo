package app.lemo.android.data

import app.lemo.android.protocol.AgentSessionsResponse
import app.lemo.android.protocol.SessionSummary
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionPagerTest {
    private fun s(n: Int, updatedAt: Long = n.toLong()) = SessionSummary("s$n", updatedAt = updatedAt)

    /** Un portátil de mentira con las reglas del de verdad (src/host/session-list.ts). */
    private inner class Host(count: Int, val paged: Boolean = true) {
        val all = (1..count).associate { "s$it" to s(it) }.toMutableMap()
        val asked = mutableListOf<Pair<Int, String?>>()
        var down = false
        var gate: CompletableDeferred<Unit>? = null

        suspend fun page(limit: Int, before: String?): AgentSessionsResponse {
            asked += limit to before
            gate?.await()
            if (down) throw IOException("sin conexión")
            val sorted = all.values.sortedWith(SESSION_ORDER)
            if (!paged) return AgentSessionsResponse(sorted)
            val from = before?.split(".")?.let { SessionSummary(it[1], updatedAt = it[0].toLong()) }
            val left = sorted.filter { from == null || SESSION_ORDER.compare(it, from) > 0 }
            val items = left.take(limit)
            return AgentSessionsResponse(items, if (left.size > limit) items.last().let { "${it.updatedAt}.${it.id}" } else null)
        }
    }

    private fun SessionPager.ids() = state.value.shown.map { it.id }
    private fun newest(count: Int, of: Int) = (of downTo of - count + 1).map { "s$it" }

    @Test
    fun showsTenAndThenTwentyMoreFromTheHost() = runBlocking {
        val host = Host(45)
        val pager = SessionPager(host::page)
        pager.refresh()
        assertEquals(newest(10, 45), pager.ids())
        assertTrue(pager.state.value.hasMore)
        pager.more()
        assertEquals(newest(30, 45), pager.ids())
        pager.more()
        assertEquals(newest(45, 45), pager.ids())
        assertFalse(pager.state.value.hasMore)
        assertEquals(listOf(10 to null, 20 to "36.s36", 20 to "16.s16"), host.asked)
        pager.more()
        assertEquals(3, host.asked.size)
    }

    @Test
    fun exactlyTenLeavesNoButton() = runBlocking {
        val pager = SessionPager(Host(10)::page)
        pager.refresh()
        assertFalse(pager.state.value.hasMore)
    }

    @Test
    fun refreshingKeepsWhatWasExpanded() = runBlocking {
        val host = Host(45)
        val pager = SessionPager(host::page)
        pager.refresh()
        pager.more()
        host.all["s50"] = s(50)
        host.all.remove("s44")
        pager.refresh()
        assertEquals(listOf("s50", "s45", "s43"), pager.ids().take(3))
        assertEquals(30, pager.ids().size)
        assertEquals(30 to null, host.asked.last())
    }

    @Test
    fun anOldHostSendsEverythingAndItIsRevealedLittleByLittle() = runBlocking {
        val host = Host(45, paged = false)
        val pager = SessionPager(host::page)
        pager.refresh()
        assertEquals(10, pager.ids().size)
        pager.more()
        assertEquals(30, pager.ids().size)
        assertFalse(pager.state.value.loadingMore)
        assertEquals(1, host.asked.size)
    }

    @Test
    fun theSavedCopyShowsAtOnceAndTheHostCorrectsIt() = runBlocking {
        val host = Host(45)
        host.all.remove("s30")
        val pager = SessionPager(host::page)
        pager.showSaved((1..45).map { s(it) })
        assertEquals(newest(10, 45), pager.ids())
        pager.refresh()
        host.gate = CompletableDeferred()
        val more = launch(start = CoroutineStart.UNDISPATCHED) { pager.more() }
        // Sin esperar al portátil ya se ve lo guardado.
        assertEquals(30, pager.ids().size)
        assertTrue("s30" in pager.ids() && pager.state.value.loadingMore)
        host.gate!!.complete(Unit)
        more.join()
        assertFalse("s30" in pager.ids())
        assertEquals(30, pager.ids().size)
        assertFalse(pager.state.value.loadingMore)
    }

    @Test
    fun ifMoreFailsTheButtonStaysAndWorksLater() = runBlocking {
        val host = Host(45)
        val pager = SessionPager(host::page)
        pager.refresh()
        host.down = true
        assertTrue(runCatching { pager.more() }.exceptionOrNull() is IOException)
        assertEquals(10, pager.state.value.visible)
        assertTrue(pager.state.value.hasMore && !pager.state.value.loadingMore)
        host.down = false
        pager.more()
        assertEquals(30, pager.ids().size)
    }

    @Test
    fun moreDuringARefreshWaitsForItAndAsksOnlyForTheRest() = runBlocking {
        val host = Host(45)
        val pager = SessionPager(host::page)
        pager.refresh()
        host.gate = CompletableDeferred()
        val refresh = launch(start = CoroutineStart.UNDISPATCHED) { pager.refresh() }
        val more = launch(start = CoroutineStart.UNDISPATCHED) { pager.more() }
        host.gate!!.complete(Unit)
        refresh.join()
        more.join()
        assertEquals(30, pager.ids().size)
        assertEquals(listOf(10 to null, 10 to null, 20 to "36.s36"), host.asked)
    }

    @Test
    fun whatWasAskedBeforeAResetIsIgnored() = runBlocking {
        val host = Host(45)
        host.gate = CompletableDeferred()
        val pager = SessionPager(host::page)
        val refresh = launch(start = CoroutineStart.UNDISPATCHED) { pager.refresh() }
        pager.reset()
        host.gate!!.complete(Unit)
        refresh.join()
        assertEquals(SessionPages(), pager.state.value)
    }

    @Test
    fun changesArriveInOrderAndDeletionsLeaveTheRest() = runBlocking {
        val pager = SessionPager(Host(12)::page)
        pager.refresh()
        pager.put(s(4, updatedAt = 100))
        assertEquals("s4", pager.ids().first())
        assertEquals(10, pager.ids().size)
        pager.remove("s4")
        assertFalse("s4" in pager.ids())
        // Un dato más nuevo que la página no se pisa.
        val merged = mergePage(listOf(s(1, 9)), AgentSessionsResponse(listOf(s(1, 5))))
        assertEquals(9L, merged.single().updatedAt)
    }

    @Test
    fun anUnreadableCursorNeverLoopsNorDeletes() = runBlocking {
        val page = AgentSessionsResponse(listOf(s(9)), next = "raro")
        var calls = 0
        val pager = SessionPager { _, _ -> calls++; page }
        pager.showSaved(listOf(s(3)))
        pager.refresh()
        assertEquals(1, calls)
        assertEquals(listOf("s9", "s3"), pager.ids())
        assertNull(pager.state.value.next)
        // Siempre el mismo cursor: tampoco.
        val stuck = SessionPager { _, _ -> calls++; AgentSessionsResponse(listOf(s(9)), next = "9.s9") }
        stuck.refresh()
        assertEquals(3, calls)
    }
}
