package app.lemo.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/**
 * Plan de la petición en curso, dentro del historial (no tapa nada). Se toca para plegarlo; en el chat
 * flotante (`compact`) empieza plegado y enseña solo el paso actual.
 */
@Composable
fun PlanCardView(key: Long, plan: Plan, compact: Boolean = false) {
    var open by rememberSaveable(key) { mutableStateOf(!compact) }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surface.copy(alpha = 0.72f),
        contentColor = MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(bottom = if (compact) 8.dp else 10.dp)) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .clickable(onClickLabel = if (open) "plegar el plan" else "desplegar el plan", role = Role.Button) { open = !open }
                    .semantics { stateDescription = if (open) "Desplegado" else "Plegado" }
                    .padding(horizontal = 14.dp, vertical = if (compact) 8.dp else 10.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        planTitle(plan),
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.primary,
                        // TalkBack dice el avance cuando cambia.
                        modifier = Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite },
                    )
                    Icon(
                        if (open) Icons.Filled.KeyboardArrowUp else Icons.Filled.KeyboardArrowDown,
                        contentDescription = null,
                        tint = muted,
                    )
                }
                // El avance ya lo dice el título.
                LinearProgressIndicator(
                    progress = { plan.done.toFloat() / plan.steps.size },
                    modifier = Modifier.fillMaxWidth().clearAndSetSemantics {},
                )
                val current = currentStep(plan)
                if (!open && current != null) {
                    Text(
                        "→ " + current.text,
                        style = MaterialTheme.typography.bodySmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (open) {
                plan.steps.forEachIndexed { i, step ->
                    val description = stepDescription(i, plan.steps.size, step)
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clearAndSetSemantics { contentDescription = description }
                            .padding(horizontal = 14.dp, vertical = 2.dp),
                    ) {
                        val style = if (compact) MaterialTheme.typography.bodySmall else MaterialTheme.typography.bodyMedium
                        val color = when (step.state) {
                            StepState.DONE -> muted
                            StepState.CURRENT -> MaterialTheme.colorScheme.primary
                            StepState.PENDING -> MaterialTheme.colorScheme.onSurface
                        }
                        Text(
                            when (step.state) {
                                StepState.DONE -> "✓"
                                StepState.CURRENT -> "→"
                                StepState.PENDING -> "○"
                            },
                            style = style,
                            color = color,
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(
                            step.text,
                            style = style,
                            color = color,
                            fontWeight = if (step.state == StepState.CURRENT) FontWeight.SemiBold else null,
                        )
                    }
                }
            }
        }
    }
}
