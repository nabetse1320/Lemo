package app.lemo.android.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PlanTest {

    // Tal como lo compone showPlan() en src/main/agent/work.ts.
    private val text = "Plan · 1/3\n✓ Abrir el informe\n→ Copiar las cifras\n○ Enviar el resumen"

    @Test
    fun parsesStepsAndProgress() {
        val plan = parsePlan(text)!!
        assertEquals(1, plan.done)
        assertEquals(
            listOf(
                PlanStep("Abrir el informe", StepState.DONE),
                PlanStep("Copiar las cifras", StepState.CURRENT),
                PlanStep("Enviar el resumen", StepState.PENDING),
            ),
            plan.steps,
        )
        assertEquals("Plan · 1 de 3", planTitle(plan))
        assertEquals("Copiar las cifras", currentStep(plan)!!.text)
        assertEquals("Paso 2 de 3, en curso: Copiar las cifras", stepDescription(1, 3, plan.steps[1]))
    }

    @Test
    fun finishedPlan_hasNoCurrentStep() {
        val plan = parsePlan("Plan · 2/2\n✓ uno\n✓ dos")!!
        assertEquals("Plan completado · 2 de 2", planTitle(plan))
        assertNull(currentStep(plan))
    }

    @Test
    fun stepWithSeveralLines_staysTogether() {
        val plan = parsePlan("Plan · 0/2\n→ Revisar\nlas dos hojas\n○ Enviar\n")!!
        assertEquals("Revisar\nlas dos hojas", plan.steps[0].text)
        assertEquals("Enviar", plan.steps[1].text)
    }

    @Test
    fun longestPlan_isRecognized() {
        val lines = (1..11).joinToString("\n") { if (it <= 10) "✓ paso $it" else "→ paso $it" }
        val plan = parsePlan("Plan · 10/11\n$lines")!!
        assertEquals(10, plan.done)
        assertEquals("paso 11", currentStep(plan)!!.text)
    }

    @Test
    fun otherNotices_stayAsNotes() {
        for (other in listOf(
            "Lemo no pudo confirmar todos los resultados de esta tarea.",
            "Plan · 1/3",
            "Plan · 1/3\n",
            "Plan · 1/3\n✓ solo uno",
            "Plan · 1/2\nsin marca\n○ dos",
            "Plan · 3/2\n✓ uno\n✓ dos",
            "Plan · 1/9\n✓ uno",
            "Nuevo Plan · 1/2\n✓ uno\n○ dos",
        )) {
            assertNull(other, parsePlan(other))
        }
    }

    @Test
    fun sameRequest_updatesTheCardInPlace() {
        val note = ChatItem.Note(1, "antes")
        val (first, key) = putPlan(listOf(note), null, parsePlan(text)!!, newKey = 2)
        assertEquals(2L, key)
        val after = first + ChatItem.Note(3, "después")
        val (second, same) = putPlan(after, key, parsePlan("Plan · 2/3\n✓ a\n✓ b\n→ c")!!, newKey = 4)
        assertEquals(2L, same)
        assertEquals(3, second.size)
        assertEquals(2, (second[1] as ChatItem.PlanCard).plan.done)
        assertEquals("después", (second[2] as ChatItem.Note).text)
    }

    @Test
    fun newRequest_orReloadedChat_addsAnotherCard() {
        val plan = parsePlan(text)!!
        val (first, _) = putPlan(emptyList(), null, plan, newKey = 1)
        val (two, key) = putPlan(first, null, plan, newKey = 2)
        assertEquals(2, two.size)
        assertEquals(2L, key)
        // La conversación se recargó y la tarjeta ya no está.
        val (reloaded, fresh) = putPlan(emptyList(), key, plan, newKey = 3)
        assertEquals(1, reloaded.size)
        assertEquals(3L, fresh)
    }
}
