package app.lemo.android.overlay

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp

/** Lo que Lemo puede hacer con el teléfono, para encenderlo y apagarlo desde la ventana flotante. */
class PhoneToggles(
    val see: Boolean,
    val setSee: (Boolean) -> Unit,
    val control: Boolean,
    val setControl: (Boolean) -> Unit,
)

private const val SEE = "Ver la pantalla"
private const val CONTROL = "Controlar el teléfono"

/** Junto a la burbuja, al mantenerla pulsada. */
@Composable
fun PhoneMenu(toggles: PhoneToggles) {
    Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surface, shadowElevation = 4.dp) {
        Column(Modifier.width(IntrinsicSize.Max).padding(horizontal = 14.dp, vertical = 4.dp)) {
            MenuRow(SEE, toggles.see, toggles.setSee)
            MenuRow(CONTROL, toggles.control, toggles.setControl)
        }
    }
}

@Composable
private fun MenuRow(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .toggleable(value = checked, role = Role.Switch, onValueChange = onChange),
    ) {
        Text(label, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
        Spacer(Modifier.width(12.dp))
        // El toque lo recoge la fila entera.
        Switch(checked = checked, onCheckedChange = null)
    }
}

/** En el chat flotante, debajo de la cabecera. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PhoneChips(toggles: PhoneToggles, modifier: Modifier = Modifier) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = modifier) {
        PhoneChip(SEE, toggles.see, toggles.setSee)
        PhoneChip(CONTROL, toggles.control, toggles.setControl)
    }
}

@Composable
private fun PhoneChip(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    FilterChip(
        selected = checked,
        onClick = { onChange(!checked) },
        label = { Text(label) },
        leadingIcon = if (checked) {
            { Icon(Icons.Filled.Check, contentDescription = null, modifier = Modifier.size(FilterChipDefaults.IconSize)) }
        } else {
            null
        },
    )
}
