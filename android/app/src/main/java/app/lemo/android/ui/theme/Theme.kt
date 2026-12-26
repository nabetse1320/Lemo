package app.lemo.android.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.lemo.android.protocol.LEMO_COLOR
import app.lemo.android.ui.LEMO_LOOK
import app.lemo.android.ui.LocalLook
import app.lemo.android.ui.Look
import app.lemo.android.ui.botColor

// La app se viste del color de con quién se habla: violeta con Lemo y el suyo con cada bot (LookTheme).
// Las superficies de cristal están en Glass.kt; aquí van los colores opacos. De los esquemas de abajo
// solo cambia con el color lo que lleva acento o tiñe el fondo (`tinted`): textos y errores, no.
object LemoColors {
    val Accent = Color(0xFFA77BFF)
    val AccentDeep = Color(0xFF7A45F0)
    val Orchid = Color(0xFFD86BFF)
    val Ink = Color(0xFF1C1B22)
}

private val LightScheme = lightColorScheme(
    primary = LemoColors.AccentDeep,
    onPrimary = Color.White,
    primaryContainer = Color(0xFFE7E7EE),
    onPrimaryContainer = Color(0xFF3A2A66),
    secondary = Color(0xFF666673),
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFE9E9EF),
    onSecondaryContainer = Color(0xFF26262E),
    tertiary = Color(0xFFA834C9),
    onTertiary = Color.White,
    tertiaryContainer = Color(0xFFEFE4F4),
    onTertiaryContainer = Color(0xFF3D0650),
    background = Color(0xFFF6F6F8),
    onBackground = LemoColors.Ink,
    surface = Color(0xFFF6F6F8),
    onSurface = LemoColors.Ink,
    surfaceVariant = Color(0xFFE6E6EC),
    onSurfaceVariant = Color(0xFF5E5E6B),
    surfaceContainerLowest = Color.White,
    surfaceContainerLow = Color(0xFFFAFAFB),
    surfaceContainer = Color(0xFFF5F5F7),
    surfaceContainerHigh = Color(0xFFEFEFF3),
    surfaceContainerHighest = Color(0xFFE7E7EC),
    outline = Color(0xFFA3A3B0),
    outlineVariant = Color(0xFFD9D9E0),
    error = Color(0xFFB3261E),
    onError = Color.White,
    errorContainer = Color(0xFFFCE4E2),
    onErrorContainer = Color(0xFF6B1410),
)

private val DarkScheme = darkColorScheme(
    primary = Color(0xFFC3A4FF),
    onPrimary = Color(0xFF240A5C),
    primaryContainer = Color(0xFF2E2E37),
    onPrimaryContainer = Color(0xFFEDE1FF),
    secondary = Color(0xFFBDBDCB),
    onSecondary = Color(0xFF24242C),
    secondaryContainer = Color(0xFF2B2B33),
    onSecondaryContainer = Color(0xFFE6E6F0),
    tertiary = Color(0xFFF0A8FF),
    onTertiary = Color(0xFF45065A),
    tertiaryContainer = Color(0xFF3A2D40),
    onTertiaryContainer = Color(0xFFFFD9FF),
    background = Color(0xFF0F0F13),
    onBackground = Color(0xFFF1F1F6),
    surface = Color(0xFF151519),
    onSurface = Color(0xFFF1F1F6),
    surfaceVariant = Color(0xFF26262C),
    onSurfaceVariant = Color(0xFFB4B4C0),
    surfaceContainerLowest = Color(0xFF0B0B0E),
    surfaceContainerLow = Color(0xFF16161A),
    surfaceContainer = Color(0xFF1B1B20),
    surfaceContainerHigh = Color(0xFF232329),
    surfaceContainerHighest = Color(0xFF2C2C33),
    outline = Color(0xFF6E6E7C),
    outlineVariant = Color(0xFF34343C),
    error = Color(0xFFFF8A9A),
    onError = Color(0xFF4A0A16),
    errorContainer = Color(0xFF4F1726),
    onErrorContainer = Color(0xFFFFD9DE),
)

private val base = Typography()

private val LemoTypography = base.copy(
    headlineLarge = base.headlineLarge.copy(fontWeight = FontWeight.Black, fontSize = 32.sp, lineHeight = 36.sp, letterSpacing = (-0.8).sp),
    headlineSmall = base.headlineSmall.copy(fontWeight = FontWeight.ExtraBold, fontSize = 25.sp, lineHeight = 30.sp, letterSpacing = (-0.4).sp),
    titleLarge = base.titleLarge.copy(fontWeight = FontWeight.ExtraBold, fontSize = 21.sp, lineHeight = 26.sp, letterSpacing = (-0.3).sp),
    titleMedium = base.titleMedium.copy(fontWeight = FontWeight.Bold, fontSize = 16.sp, lineHeight = 22.sp),
    titleSmall = base.titleSmall.copy(fontWeight = FontWeight.SemiBold),
    bodyLarge = TextStyle(fontSize = 16.sp, lineHeight = 23.sp, letterSpacing = 0.1.sp),
    bodyMedium = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, letterSpacing = 0.1.sp),
    labelLarge = base.labelLarge.copy(fontWeight = FontWeight.SemiBold),
)

private val LemoShapes = Shapes(
    extraSmall = RoundedCornerShape(10.dp),
    small = RoundedCornerShape(14.dp),
    medium = RoundedCornerShape(20.dp),
    large = RoundedCornerShape(26.dp),
    extraLarge = RoundedCornerShape(32.dp),
)

private val Night = Color(0xFF0D0A16)

internal fun contrast(a: Color, b: Color): Float {
    val (x, y) = listOf(a.luminance() + 0.05f, b.luminance() + 0.05f)
    return maxOf(x, y) / minOf(x, y)
}

/** Lo acerca a `to` lo justo para que se lea sobre `on`. */
internal fun Color.readableOn(on: Color, to: Color, ratio: Float): Color =
    (0..20).map { lerp(this, to, it / 20f) }.first { contrast(it, on) >= ratio || it == to }

/** El color del bot o de Lemo, para lo que no lleva la cara. */
private fun accentOf(look: Look): Color = if (look.color == LEMO_COLOR) LemoColors.AccentDeep else botColor(look.color)

private fun ColorScheme.tinted(c: Color, dark: Boolean): ColorScheme {
    fun tone(base: Color, share: Float) = lerp(base, c, share)
    return if (dark) {
        val primary = c.readableOn(Color(0xFF1C1826), Color.White, 7f)
        copy(
            primary = primary,
            onPrimary = lerp(c, Color.Black, 0.72f),
            primaryContainer = tone(Color(0xFF1E1B28), 0.3f),
            onPrimaryContainer = lerp(c, Color.White, 0.8f),
            secondaryContainer = tone(Color(0xFF24212E), 0.12f),
            background = tone(Night, 0.05f),
            surface = tone(Color(0xFF14111D), 0.05f),
            surfaceVariant = tone(Color(0xFF26232F), 0.1f),
            surfaceContainerLowest = tone(Color(0xFF0B0912), 0.04f),
            surfaceContainerLow = tone(Color(0xFF16131F), 0.06f),
            surfaceContainer = tone(Color(0xFF1B1825), 0.07f),
            surfaceContainerHigh = tone(Color(0xFF221F2D), 0.09f),
            surfaceContainerHighest = tone(Color(0xFF2A2736), 0.1f),
            outlineVariant = tone(Color(0xFF34313F), 0.12f),
        )
    } else {
        val primary = c.readableOn(Color(0xFFF4F1FA), Color.Black, 5f)
        copy(
            primary = primary,
            primaryContainer = lerp(c, Color.White, 0.8f),
            onPrimaryContainer = lerp(c, Night, 0.62f),
            secondaryContainer = tone(Color(0xFFF1EFF6), 0.08f),
            background = tone(Color(0xFFFBFAFD), 0.05f),
            surface = tone(Color(0xFFFCFBFE), 0.03f),
            surfaceVariant = tone(Color(0xFFEDEBF3), 0.07f),
            surfaceContainerLow = tone(Color(0xFFFAF9FC), 0.04f),
            surfaceContainer = tone(Color(0xFFF6F5FA), 0.05f),
            surfaceContainerHigh = tone(Color(0xFFF1EFF6), 0.06f),
            surfaceContainerHighest = tone(Color(0xFFEAE8F1), 0.07f),
            outlineVariant = tone(Color(0xFFDEDBE6), 0.1f),
        )
    }
}

/** Todo lo de dentro se ve con la cara y el color de [look]: el del bot con el que se habla, o el de Lemo. */
@Composable
fun LookTheme(look: Look, content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    val accent = accentOf(look)
    val scheme = remember(accent, dark) { (if (dark) DarkScheme else LightScheme).tinted(accent, dark) }
    val glass = remember(accent, dark) { glassOf(accent, dark, scheme.primary) }
    CompositionLocalProvider(LocalLook provides look, LocalGlass provides glass) {
        MaterialTheme(colorScheme = scheme, typography = MaterialTheme.typography, shapes = MaterialTheme.shapes, content = content)
    }
}

/** Tema Material 3 de la app, con los colores de Lemo; sigue el modo claro/oscuro del sistema. */
@Composable
fun LemoTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    CompositionLocalProvider(LocalContentColor provides if (dark) DarkScheme.onSurface else LightScheme.onSurface) {
        MaterialTheme(
            colorScheme = if (dark) DarkScheme else LightScheme,
            typography = LemoTypography,
            shapes = LemoShapes,
            content = { LookTheme(LEMO_LOOK, content) },
        )
    }
}
