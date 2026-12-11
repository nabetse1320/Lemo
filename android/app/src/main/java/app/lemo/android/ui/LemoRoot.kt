package app.lemo.android.ui

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.Surface
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle

/** Raíz de la interfaz: cambia de pantalla según el estado y muestra los avisos breves. */
@Composable
fun LemoRoot(vm: AppViewModel) {
    val screen by vm.screen.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }

    LaunchedEffect(Unit) {
        vm.toasts.collect { snackbar.showSnackbar(it) }
    }

    val pending by vm.pendingLink.collectAsStateWithLifecycle()
    val config by vm.config.collectAsStateWithLifecycle()

    // Surface fija el color del texto y de los iconos (claro u oscuro) para todas las pantallas.
    Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize()) {
    Box(modifier = Modifier.fillMaxSize()) {
        Crossfade(targetState = screen, animationSpec = tween(180), label = "screen") { current ->
            when (current) {
                Screen.Pairing -> PairingScreen(vm)
                Screen.Sessions -> SessionsScreen(vm)
                Screen.Chat -> ChatScreen(vm)
                Screen.Tasks -> TasksScreen(vm)
                Screen.TaskDetail -> TaskDetailScreen(vm)
            }
        }
        SnackbarHost(
            hostState = snackbar,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(16.dp),
        )
    }
    }

    // Enlace de emparejamiento con el móvil ya emparejado: confirmar antes de cambiar de portátil.
    pending?.let { link ->
        AlertDialog(
            onDismissRequest = vm::cancelPendingLink,
            title = { Text("Emparejar de nuevo") },
            text = {
                Text("Ya estás emparejado con ${config?.hostName.orEmpty()}. ¿Emparejar de nuevo con ${link.hostName}?")
            },
            confirmButton = { TextButton(onClick = vm::confirmPendingLink) { Text("Emparejar") } },
            dismissButton = { TextButton(onClick = vm::cancelPendingLink) { Text("Cancelar") } },
        )
    }
}
