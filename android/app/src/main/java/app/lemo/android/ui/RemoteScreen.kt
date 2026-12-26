package app.lemo.android.ui

import android.app.Activity
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.core.view.WindowCompat
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

// Pantalla del portátil en el móvil: se ve en directo (ver RemoteControl) y se controla con toques.
// Toque = clic, doble toque = doble clic, mantener = clic derecho, pellizcar = ampliar, arrastrar
// (con zoom) = moverse. Pensada para iniciar sesión o resolver un captcha cuando Lemo pide ayuda.

private val Backdrop = Color(0xFF07040F)
private val BarColor = Color(0xE01A1033)
private val OnBar = Color(0xFFF2ECFF)
private val OnBarMuted = Color(0xFFB9AED6)

@Composable
fun RemoteScreen(vm: AppViewModel) {
    val ui by vm.remote.ui.collectAsStateWithLifecycle()
    val approvals by vm.approvals.collectAsStateWithLifecycle()
    val config by vm.config.collectAsStateWithLifecycle()
    val hostName = config?.hostName?.takeIf { it.isNotBlank() } ?: "el portátil"
    // Petición de ayuda pendiente de esta conversación (o, si no hay, cualquiera): «Ya terminé».
    val handoff = approvals.values
        .filter { it.isHandoff }
        .let { list -> list.firstOrNull { it.sessionId == ui.sessionId } ?: list.firstOrNull() }

    BackHandler(onBack = vm::closeRemoteScreen)
    KeepCapturingWhileVisible(vm)
    AllowRotation()
    LightStatusBar()

    var keyboard by rememberSaveable { mutableStateOf(false) }
    var showHelp by rememberSaveable { mutableStateOf(true) }
    // En horizontal la imagen necesita todo el alto: cabecera de una sola línea con la petición dentro.
    val landscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE
    val ask = handoff?.summary?.lineSequence()?.firstOrNull()?.takeIf { it.isNotBlank() }

    Column(Modifier.fillMaxSize().background(Backdrop)) {
        // Cabecera: volver, nombre y estado; «Ya terminé» si Lemo espera a que hagas algo.
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(BarColor)
                .statusBarsPadding()
                .padding(start = 4.dp, end = 12.dp, top = if (landscape) 0.dp else 4.dp, bottom = if (landscape) 0.dp else 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = vm::closeRemoteScreen) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Volver", tint = OnBar)
            }
            Column(Modifier.weight(if (landscape && ask != null) 0.35f else 1f)) {
                Text(
                    "Pantalla de $hostName",
                    color = OnBar,
                    style = if (landscape) MaterialTheme.typography.titleSmall else MaterialTheme.typography.titleMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                LiveStatus(ui)
            }
            if (landscape && ask != null) {
                Text(
                    ask,
                    color = MaterialTheme.colorScheme.tertiary,
                    style = MaterialTheme.typography.bodyMedium,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(0.65f).padding(horizontal = 12.dp),
                )
            }
            if (handoff != null) {
                Button(
                    onClick = {
                        vm.respondApproval(handoff.id, true)
                        vm.closeRemoteScreen()
                    },
                    contentPadding = PaddingValues(horizontal = 14.dp),
                    modifier = Modifier.height(if (landscape) 36.dp else 40.dp),
                ) { Text("Ya terminé") }
            }
        }

        // Lo que pide Lemo, para tenerlo a la vista mientras se hace.
        if (!landscape) ask?.let { ask ->
            Surface(color = MaterialTheme.colorScheme.tertiaryContainer, modifier = Modifier.fillMaxWidth()) {
                Text(
                    ask,
                    color = MaterialTheme.colorScheme.onTertiaryContainer,
                    style = MaterialTheme.typography.bodyMedium,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                )
            }
        }

        Box(Modifier.weight(1f).fillMaxWidth()) {
            RemoteView(vm, ui, onFirstTouch = { showHelp = false })
            if (showHelp && ui.frame != null) {
                Surface(
                    color = BarColor,
                    shape = RoundedCornerShape(14.dp),
                    modifier = Modifier.align(Alignment.BottomCenter).padding(12.dp),
                ) {
                    Text(
                        if (landscape) "Toca para hacer clic · mantén para clic derecho · pellizca para ampliar"
                        else "Toca para hacer clic · mantén para clic derecho · pellizca para ampliar · gira el móvil para verla más grande",
                        color = OnBar,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                    )
                }
            }
        }

        Column(Modifier.fillMaxWidth().background(BarColor).navigationBarsPadding().imePadding()) {
            AnimatedVisibility(visible = keyboard) {
                TypePanel(onSend = { text, enter -> vm.remote.type(text, enter) })
            }
            KeyBar(
                keyboard = keyboard,
                onKeyboard = { keyboard = !keyboard },
                onKey = vm.remote::key,
                onScroll = { down -> vm.remote.scroll(ui.width / 2, ui.height / 2, down) },
                enabled = ui.frame != null,
                compact = landscape,
            )
        }
    }
}

/** «En directo» si hay imagen y sin error; si no, el error o «Conectando…». */
@Composable
private fun LiveStatus(ui: RemoteUi) {
    val text = when {
        ui.error != null && ui.frame == null -> ui.error
        ui.error != null -> "Sin imagen nueva: ${ui.error}"
        ui.frame == null -> "Conectando…"
        ui.acting -> "Enviando…"
        else -> "En directo"
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        if (ui.frame != null && ui.error == null) {
            Box(Modifier.size(7.dp).clip(CircleShape).background(Color(0xFFC3A4FF)))
            Spacer(Modifier.width(6.dp))
        }
        Text(text, color = OnBarMuted, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** Ve la pantalla solo mientras está delante: en segundo plano o al salir se corta. */
@Composable
private fun KeepCapturingWhileVisible(vm: AppViewModel) {
    val owner = LocalLifecycleOwner.current
    DisposableEffect(owner) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> vm.remote.setVisible(true)
                Lifecycle.Event.ON_STOP -> vm.remote.setVisible(false)
                else -> Unit
            }
        }
        owner.lifecycle.addObserver(observer)
        if (owner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) vm.remote.setVisible(true)
        onDispose {
            owner.lifecycle.removeObserver(observer)
            vm.remote.setVisible(false)
        }
    }
}

/** La app va en vertical; esta pantalla deja girar el móvil para ver el portátil más grande. */
@Composable
private fun AllowRotation() {
    val activity = LocalContext.current as? Activity ?: return
    DisposableEffect(activity) {
        val previous = activity.requestedOrientation
        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_FULL_USER
        onDispose { activity.requestedOrientation = previous }
    }
}

/** Esta pantalla es siempre negra: la hora y la batería, en blanco también con el tema claro. */
@Composable
private fun LightStatusBar() {
    val window = (LocalContext.current as? Activity)?.window ?: return
    DisposableEffect(window) {
        val bars = WindowCompat.getInsetsController(window, window.decorView)
        val previous = bars.isAppearanceLightStatusBars
        bars.isAppearanceLightStatusBars = false
        onDispose { bars.isAppearanceLightStatusBars = previous }
    }
}

/** La captura con zoom, desplazamiento y toques traducidos a píxeles del portátil. */
@Composable
private fun RemoteView(vm: AppViewModel, ui: RemoteUi, onFirstTouch: () -> Unit) {
    val frame = ui.frame
    if (frame == null) {
        Column(Modifier.fillMaxSize(), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
            if (ui.error == null) {
                CircularProgressIndicator(color = OnBar)
                Spacer(Modifier.height(12.dp))
                Text("Conectando con la pantalla…", color = OnBarMuted)
            } else {
                Icon(Icons.Filled.Lock, contentDescription = null, tint = OnBarMuted)
                Spacer(Modifier.height(8.dp))
                Text(ui.error, color = OnBar, modifier = Modifier.padding(horizontal = 32.dp))
            }
        }
        return
    }
    var zoom by remember { mutableFloatStateOf(1f) }
    var pan by remember { mutableStateOf(Offset.Zero) }
    var tap by remember { mutableStateOf<Offset?>(null) }
    val ripple = remember { Animatable(0f) }
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current

    BoxWithConstraints(Modifier.fillMaxSize()) {
        val boxW = constraints.maxWidth.toFloat()
        val boxH = constraints.maxHeight.toFloat()
        val imgW = frame.width.toFloat()
        val imgH = frame.height.toFloat()
        // Encaje (ContentScale.Fit) y su rectángulo dentro de la caja, sin zoom.
        val fit = min(boxW / imgW, boxH / imgH)
        val left = (boxW - imgW * fit) / 2f
        val top = (boxH - imgH * fit) / 2f
        val center = Offset(boxW / 2f, boxH / 2f)

        /** Punto de la caja → píxel de la captura (null si cae fuera de la imagen). */
        fun toRemote(p: Offset): Pair<Int, Int>? {
            val unzoomed = (p - center - pan) / zoom + center
            val x = (unzoomed.x - left) / fit
            val y = (unzoomed.y - top) / fit
            if (x < 0 || y < 0 || x > imgW || y > imgH) return null
            // La captura puede tener otro tamaño que el informado (escalas): se pasa al espacio de ui.width.
            val sx = if (ui.width > 0) ui.width / imgW else 1f
            val sy = if (ui.height > 0) ui.height / imgH else 1f
            return (x * sx).roundToInt() to (y * sy).roundToInt()
        }

        fun clampPan(p: Offset, z: Float): Offset {
            val maxX = max(0f, (imgW * fit * z - boxW) / 2f)
            val maxY = max(0f, (imgH * fit * z - boxH) / 2f)
            return Offset(p.x.coerceIn(-maxX, maxX), p.y.coerceIn(-maxY, maxY))
        }

        fun feedback(p: Offset) {
            tap = p
            scope.launch {
                ripple.snapTo(0f)
                ripple.animateTo(1f, tween(450))
            }
        }

        Box(
            Modifier
                .fillMaxSize()
                .pointerInput(frame.width, frame.height) {
                    detectTransformGestures { _, gesturePan, gestureZoom, _ ->
                        onFirstTouch()
                        val z = (zoom * gestureZoom).coerceIn(1f, 5f)
                        zoom = z
                        pan = clampPan(pan + gesturePan, z)
                    }
                }
                .pointerInput(frame.width, frame.height, ui.width, ui.height) {
                    detectTapGestures(
                        onTap = { p ->
                            onFirstTouch()
                            toRemote(p)?.let { (x, y) ->
                                feedback(p)
                                vm.remote.click(x, y)
                            }
                        },
                        onDoubleTap = { p ->
                            toRemote(p)?.let { (x, y) ->
                                feedback(p)
                                vm.remote.doubleClick(x, y)
                            }
                        },
                        onLongPress = { p ->
                            toRemote(p)?.let { (x, y) ->
                                feedback(p)
                                vm.remote.rightClick(x, y)
                            }
                        },
                    )
                }
                .semantics { contentDescription = "Pantalla del portátil. Toca para hacer clic." },
        ) {
            Image(
                bitmap = frame,
                contentDescription = null,
                contentScale = ContentScale.Fit,
                modifier = Modifier
                    .fillMaxSize()
                    .graphicsLayer {
                        scaleX = zoom
                        scaleY = zoom
                        translationX = pan.x
                        translationY = pan.y
                    },
            )
            // Círculo que se expande donde se tocó: confirma el clic mientras llega la nueva captura.
            tap?.let { p ->
                val r = with(density) { 22.dp.toPx() }
                Box(
                    Modifier
                        .offset { IntOffset((p.x - r).roundToInt(), (p.y - r).roundToInt()) }
                        .size(44.dp)
                        .graphicsLayer {
                            val s = 0.5f + ripple.value
                            scaleX = s
                            scaleY = s
                            alpha = 1f - ripple.value
                        }
                        .border(2.dp, Color(0xFFC3A4FF), CircleShape),
                )
            }
            if (zoom > 1.01f) {
                TextButton(
                    onClick = {
                        zoom = 1f
                        pan = Offset.Zero
                    },
                    modifier = Modifier.align(Alignment.TopEnd).padding(8.dp).background(BarColor, RoundedCornerShape(20.dp)),
                ) { Text("Ver todo", color = OnBar) }
            }
        }
    }
    LaunchedEffect(frame.width, frame.height) {
        zoom = 1f
        pan = Offset.Zero
    }
}

/** Campo para escribir en el portátil (lo que tenga el foco allí). Puede ocultar lo que se escribe. */
@Composable
private fun TypePanel(onSend: (String, Boolean) -> Unit) {
    var text by remember { mutableStateOf("") }
    var hidden by rememberSaveable { mutableStateOf(false) }
    var enter by rememberSaveable { mutableStateOf(false) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    fun send() {
        onSend(text, enter)
        text = ""
    }
    Column(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = text,
                onValueChange = { text = it },
                placeholder = { Text("Escribe aquí y pulsa Escribir") },
                singleLine = true,
                visualTransformation = if (hidden) PasswordVisualTransformation() else VisualTransformation.None,
                keyboardOptions = KeyboardOptions(
                    keyboardType = if (hidden) KeyboardType.Password else KeyboardType.Text,
                    imeAction = ImeAction.Send,
                    autoCorrectEnabled = false,
                ),
                keyboardActions = KeyboardActions(onSend = { send() }),
                modifier = Modifier.weight(1f).focusRequester(focus),
            )
            Spacer(Modifier.width(8.dp))
            Button(onClick = { send() }, enabled = text.isNotEmpty() || enter, modifier = Modifier.height(52.dp)) { Text("Escribir") }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(checked = enter, onCheckedChange = { enter = it })
            Text("y pulsar Intro", color = OnBar, style = MaterialTheme.typography.bodySmall)
            Spacer(Modifier.weight(1f))
            TextButton(onClick = { hidden = !hidden }) {
                Text(if (hidden) "Mostrar lo que escribo" else "Ocultar (contraseñas)", color = OnBar)
            }
        }
    }
}

/** Teclas que no tiene el teclado del móvil, desplazar y abrir el campo de texto. */
@Composable
private fun KeyBar(
    keyboard: Boolean,
    onKeyboard: () -> Unit,
    onKey: (String) -> Unit,
    onScroll: (Boolean) -> Unit,
    enabled: Boolean,
    compact: Boolean = false,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 8.dp, vertical = if (compact) 2.dp else 8.dp)
            .alpha(if (enabled) 1f else 0.5f),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        FilledTonalButton(
            onClick = onKeyboard,
            enabled = enabled,
            colors = if (keyboard) ButtonDefaults.filledTonalButtonColors(containerColor = MaterialTheme.colorScheme.primary, contentColor = MaterialTheme.colorScheme.onPrimary) else ButtonDefaults.filledTonalButtonColors(),
        ) { Text(if (keyboard) "Cerrar teclado" else "Teclado") }
        BarKey("Intro", enabled) { onKey("Return") }
        BarKey("Selec. todo", enabled) { onKey("ctrl+a") }
        BarKey("Tab", enabled) { onKey("Tab") }
        BarKey("Borrar", enabled) { onKey("BackSpace") }
        BarKey("Esc", enabled) { onKey("Escape") }
        IconButton(onClick = { onScroll(false) }, enabled = enabled) {
            Icon(Icons.Filled.KeyboardArrowUp, contentDescription = "Subir la página", tint = OnBar)
        }
        IconButton(onClick = { onScroll(true) }, enabled = enabled) {
            Icon(Icons.Filled.KeyboardArrowDown, contentDescription = "Bajar la página", tint = OnBar)
        }
    }
}

@Composable
private fun BarKey(label: String, enabled: Boolean, onClick: () -> Unit) {
    Surface(
        onClick = onClick,
        enabled = enabled,
        shape = RoundedCornerShape(10.dp),
        color = Color(0x1FFFFFFF),
        contentColor = OnBar,
    ) {
        Text(label, style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp))
    }
}
