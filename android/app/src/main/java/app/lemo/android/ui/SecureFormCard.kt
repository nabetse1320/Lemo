package app.lemo.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import app.lemo.android.protocol.PendingSecureForm
import app.lemo.android.ui.theme.GlassSurface

private const val VALUE_MAX = 512

/**
 * Formulario seguro (herramienta secure_form): campos que rellena el usuario. Lo que se escribe en
 * los campos ocultos no lo ve Lemo: el portátil lo guarda en memoria y lo escribe donde haga falta.
 * Los valores viven solo en esta tarjeta hasta enviarla (luego se borran) y nunca se guardan.
 */
@Composable
fun SecureFormCard(
    form: PendingSecureForm,
    onSubmit: (id: String, values: Map<String, String>?) -> Unit,
    /** Quién lo pide, si no es esta conversación. */
    errand: String? = null,
) {
    val values = remember(form.id) { mutableStateMapOf<String, String>() }
    var reveal by remember(form.id) { mutableStateOf(setOf<String>()) }
    // Al cerrar la tarjeta (enviada, cancelada o resuelta en otro sitio) no queda nada en memoria.
    DisposableEffect(form.id) { onDispose { values.clear() } }
    val accent = MaterialTheme.colorScheme.primary
    GlassSurface(
        shape = RoundedCornerShape(24.dp),
        tint = accent.copy(alpha = 0.14f),
        liquid = false,
        elevation = 6.dp,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
    ) {
        Column(Modifier.padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    Modifier.size(28.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primaryContainer),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.Filled.Lock,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onPrimaryContainer,
                        modifier = Modifier.size(16.dp),
                    )
                }
                Spacer(Modifier.width(10.dp))
                Text("Formulario seguro", style = MaterialTheme.typography.labelLarge, color = accent)
            }
            if (errand != null) ErrandOrigin(errand)
            Spacer(Modifier.height(10.dp))
            Text(form.title, style = MaterialTheme.typography.titleMedium)
            val about = listOfNotNull(
                form.reason.takeIf { it.isNotBlank() },
                form.site.takeIf { it.isNotBlank() }?.let { "Dónde: $it" },
            )
            if (about.isNotEmpty()) {
                Spacer(Modifier.height(4.dp))
                Text(
                    about.joinToString("\n"),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            form.fields.forEachIndexed { i, field ->
                Spacer(Modifier.height(8.dp))
                val password = field.kind == "password"
                val shown = field.name in reveal
                OutlinedTextField(
                    value = values[field.name].orEmpty(),
                    onValueChange = { values[field.name] = it.take(VALUE_MAX) },
                    label = { Text(field.label) },
                    singleLine = true,
                    visualTransformation = if (password && !shown) PasswordVisualTransformation() else VisualTransformation.None,
                    keyboardOptions = KeyboardOptions(
                        keyboardType = when (field.kind) {
                            "password" -> KeyboardType.Password
                            "email" -> KeyboardType.Email
                            else -> KeyboardType.Text
                        },
                        imeAction = if (i == form.fields.lastIndex) ImeAction.Done else ImeAction.Next,
                    ),
                    trailingIcon = if (password) {
                        {
                            TextButton(onClick = { reveal = if (shown) reveal - field.name else reveal + field.name }) {
                                Text(if (shown) "Ocultar" else "Ver")
                            }
                        }
                    } else {
                        null
                    },
                    supportingText = {
                        Text(if (field.secret) "Lemo no lo ve: lo escribe por ti sin leerlo." else "Lemo verá este dato.")
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            Spacer(Modifier.height(12.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = {
                    values.clear()
                    onSubmit(form.id, null)
                }) { Text("Cancelar") }
                Spacer(Modifier.width(8.dp))
                Button(onClick = {
                    val sent = form.fields.associate { it.name to values[it.name].orEmpty() }
                    values.clear()
                    onSubmit(form.id, sent)
                }) { Text("Enviar") }
            }
        }
    }
}
