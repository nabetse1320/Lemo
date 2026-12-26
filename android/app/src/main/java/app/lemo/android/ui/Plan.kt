package app.lemo.android.ui

// El plan de Lemo llega como un aviso («notice») con este formato (src/main/agent/work.ts):
//   Plan · 1/3
//   ✓ hecho
//   → actual
//   ○ pendiente
// Aquí se reconoce y se decide qué tarjeta actualizar. Puro: se prueba en la JVM.

enum class StepState { DONE, CURRENT, PENDING }

data class PlanStep(val text: String, val state: StepState)

data class Plan(val done: Int, val steps: List<PlanStep>)

/** El host admite planes de 2 a 11 pasos. */
private val PLAN_HEADER = Regex("^Plan · (\\d{1,2})/([2-9]|1[01])\n")
private val PLAN_MARKS = mapOf("✓ " to StepState.DONE, "→ " to StepState.CURRENT, "○ " to StepState.PENDING)

/** El plan del aviso, o null si no tiene ese formato (entonces es una nota como cualquier otra). */
fun parsePlan(text: String): Plan? {
    val header = PLAN_HEADER.find(text) ?: return null
    val done = header.groupValues[1].toInt()
    val total = header.groupValues[2].toInt()
    val steps = mutableListOf<PlanStep>()
    for (line in text.substring(header.range.last + 1).trimEnd('\n').split('\n')) {
        val state = PLAN_MARKS[line.take(2)]
        if (state != null) {
            steps.add(PlanStep(line.drop(2), state))
        } else {
            // Un paso con varias líneas; antes del primero no puede haber texto suelto.
            val last = steps.removeLastOrNull() ?: return null
            steps.add(last.copy(text = last.text + "\n" + line))
        }
    }
    return if (steps.size == total && done <= total) Plan(done, steps) else null
}

/** Actualiza en su sitio la tarjeta `key` (la de esta petición); si ya no está, añade una con `newKey`. */
fun putPlan(items: List<ChatItem>, key: Long?, plan: Plan, newKey: Long): Pair<List<ChatItem>, Long> {
    val at = if (key == null) -1 else items.indexOfLast { it is ChatItem.PlanCard && it.key == key }
    if (at < 0) return items + ChatItem.PlanCard(newKey, plan) to newKey
    return items.toMutableList().also { it[at] = ChatItem.PlanCard(items[at].key, plan) } to items[at].key
}

fun planTitle(plan: Plan): String =
    (if (plan.done >= plan.steps.size) "Plan completado" else "Plan") + " · ${plan.done} de ${plan.steps.size}"

/** Lo que dice TalkBack de cada paso. */
fun stepDescription(index: Int, total: Int, step: PlanStep): String {
    val state = when (step.state) {
        StepState.DONE -> "hecho"
        StepState.CURRENT -> "en curso"
        StepState.PENDING -> "pendiente"
    }
    return "Paso ${index + 1} de $total, $state: ${step.text}"
}

/** El paso que se enseña con la tarjeta plegada: el actual o, si no hay, el primero pendiente. */
fun currentStep(plan: Plan): PlanStep? =
    plan.steps.firstOrNull { it.state == StepState.CURRENT } ?: plan.steps.firstOrNull { it.state == StepState.PENDING }
