package app.lemo.android.ui

import androidx.compose.foundation.lazy.rememberLazyListState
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
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.graphics.Color
import app.lemo.android.ui.theme.BackdropSource
import app.lemo.android.ui.theme.LiquidBackdrop
import app.lemo.android.ui.theme.LocalBackdrop
import app.lemo.android.ui.theme.LookTheme
import app.lemo.android.ui.theme.backdropSource
import androidx.lifecycle.compose.collectAsStateWithLifecycle

/** Raíz de la interfaz: cambia de pantalla según el estado y muestra los avisos breves. */
/** La conversación que se ve. Al volver al inicio se queda como estaba hasta que se va: vm.chat ya es otra, vacía. */
@Composable
internal fun shownChat(vm: AppViewModel): ChatUi {
    val chat by vm.chat.collectAsStateWithLifecycle()
    val screen by vm.screen.collectAsStateWithLifecycle()
    val last = remember { arrayOf(chat) }
    if (screen == Screen.Chat) last[0] = chat
    return last[0]
}

@Composable
fun LemoRoot(vm: AppViewModel) {
    val screen by vm.screen.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }

    // Fuera de la pantalla: al volver de una conversación la lista sigue donde estaba.
    val sessionsList = rememberLazyListState()

    LaunchedEffect(Unit) {
        vm.toasts.collect { snackbar.showSnackbar(it) }
    }

    val pending by vm.pendingLink.collectAsStateWithLifecycle()
    val config by vm.config.collectAsStateWithLifecycle()

    // Surface fija el color del texto y de los iconos (claro u oscuro) para todas las pantallas.
    // Fondo con luz de color detrás de todo; las pantallas son transparentes y su cristal lo deja ver.
    // El fondo se graba para que el cristal líquido la vea (y la doble) por detrás.
    // En la conversación de un bot, toda la pantalla toma su cara y su color.
    val chat = shownChat(vm)
    val bots by vm.bots.collectAsStateWithLifecycle()
    val chatLook = lookIn(chat.sessionId, bots)
    val aurora = remember { BackdropSource() }
    LookTheme(if (screen == Screen.Chat) chatLook else LEMO_LOOK) { LiquidBackdrop(Modifier.backdropSource(aurora)) }
    CompositionLocalProvider(LocalBackdrop provides listOf(aurora)) {
    Surface(color = Color.Transparent, contentColor = MaterialTheme.colorScheme.onBackground, modifier = Modifier.fillMaxSize()) {
    Box(modifier = Modifier.fillMaxSize()) {
        Crossfade(targetState = screen, animationSpec = tween(180), label = "screen") { current ->
            when (current) {
                Screen.Pairing -> PairingScreen(vm)
                Screen.Sessions -> SessionsScreen(vm, sessionsList)
                Screen.Chat -> LookTheme(chatLook) { ChatScreen(vm) }
                Screen.Tasks -> TasksScreen(vm)
                Screen.TaskDetail -> TaskDetailScreen(vm)
                Screen.Remote -> RemoteScreen(vm)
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
    }

    val botForm by vm.botForm.collectAsStateWithLifecycle()
    botForm?.let { bot -> key(bot.id) { BotDialog(vm, bot, onDismiss = vm::closeBotForm) } }
    val groupForm by vm.groupForm.collectAsStateWithLifecycle()
    groupForm?.let { group -> key(group.id) { GroupDialog(vm, group, onDismiss = vm::closeGroupForm) } }

    // Imagen o vídeo compartido a pantalla completa.
    MediaViewer(vm.media)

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
