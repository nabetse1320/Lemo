package app.lemo.android

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.lifecycle.viewmodel.compose.viewModel
import app.lemo.android.ui.AppViewModel
import app.lemo.android.ui.LemoRoot
import app.lemo.android.ui.theme.LemoTheme

/** Única actividad: toda la interfaz está en Compose (ver ui/LemoRoot.kt). */
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            LemoTheme {
                val vm: AppViewModel = viewModel()
                LemoRoot(vm)
            }
        }
    }
}
