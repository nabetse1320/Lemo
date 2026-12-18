package app.lemo.android.ui
import org.junit.Assert.*
import org.junit.Test

class WidgetTest {
    @Test fun mini() {
        val raw="""{"type":"app","title":"Panel","state":{"A":5},"rows":[["slider","Valor","A",0,10,1],["value","Doble","A 2 *"],["button","Sumar","A","A 1 +"]]}"""
        val app=parseMini(raw)!!
        assertEquals(10.0,miniEval(app.rows[1][2],app.initial)!!,0.01)
        assertNull(parseMini(raw.replace("A 2 *","A code")))
        assertNull(parseMini(raw.replace("A 1 +","Z 1 +")))
        assertNull(miniEval("A 0 /",app.initial))
    }
    @Test fun formulas() {
        assertEquals(490.0,evaluate("A B * C +",listOf(5.0,80.0,90.0))!!,0.001)
        assertNull(evaluate("A B /",listOf(5.0,0.0)))
        assertNull(evaluate("A shell",listOf(1.0)))
    }
    @Test fun cards() {
        val chart="""{"type":"donut","title":"Gastos","rows":[["Bus",20],["Hotel",80]]}"""
        assertTrue(validWidget(chart))
        assertFalse(validWidget(chart.replace("20","-20")))
        assertFalse(validWidget(chart.replace("donut","script")))
        val fence="\u0060\u0060\u0060"
        assertEquals("Hola",spokenReply("Hola\n"+fence+"lemo-widget\n"+chart+"\n"+fence).trim())
    }
}
