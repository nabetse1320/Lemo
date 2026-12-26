package app.lemo.android.ui

import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp

/** Menú de «⋮» y de las filas, con las esquinas del resto de la app. */
@Composable
fun LemoMenu(expanded: Boolean, onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) =
    DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismiss,
        shape = RoundedCornerShape(18.dp),
        containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
        content = content,
    )

/** Opción con su icono; con `checked`, un interruptor al lado. */
@Composable
fun MenuItem(text: String, icon: ImageVector, checked: Boolean? = null, onClick: () -> Unit) =
    DropdownMenuItem(
        text = { Text(text) },
        leadingIcon = { Icon(icon, contentDescription = null) },
        trailingIcon = checked?.let { on -> { Switch(checked = on, onCheckedChange = null) } },
        onClick = onClick,
    )
