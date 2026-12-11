package app.lemo.android

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.viewmodel.compose.viewModel
import app.lemo.android.ui.AppViewModel
import app.lemo.android.ui.LemoRoot
import app.lemo.android.ui.theme.LemoTheme
import kotlinx.coroutines.channels.Channel

/** Única actividad: toda la interfaz está en Compose (ver ui/LemoRoot.kt). */
class MainActivity : ComponentActivity() {
    /** Enlaces lemo://pair recibidos; la interfaz los consume cuando ya existe el ViewModel. */
    private val pairLinks = Channel<String>(Channel.UNLIMITED)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // Solo en la primera creación: al girar la pantalla el mismo intent se procesaría otra vez.
        if (savedInstanceState == null) queueLink(intent)
        setContent {
            LemoTheme {
                val vm: AppViewModel = viewModel()
                LaunchedEffect(Unit) {
                    for (text in pairLinks) vm.onPairLinkText(text)
                }
                LemoRoot(vm)
            }
        }
    }

    /** Con launchMode singleTop, abrir un lemo://pair con la app ya abierta llega aquí. */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        queueLink(intent)
    }

    private fun queueLink(intent: Intent?) {
        val data = intent?.dataString ?: return
        if (data.startsWith("lemo://", ignoreCase = true)) pairLinks.trySend(data)
    }
}
