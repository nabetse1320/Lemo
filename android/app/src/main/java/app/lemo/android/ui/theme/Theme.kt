package app.lemo.android.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// Paleta de Lemo en el escritorio (src/renderer/styles.css): cian #46C2FF, azul #1F8FD6, tinta
// #0F1B2A y grises azulados. Sin verdes.
object LemoColors {
    val Accent = Color(0xFF46C2FF)
    val AccentDeep = Color(0xFF1F8FD6)
    val Ink = Color(0xFF0F1B2A)
}

private val LightScheme = lightColorScheme(
    primary = LemoColors.AccentDeep,
    onPrimary = Color.White,
    primaryContainer = Color(0xFFD3EEFF),
    onPrimaryContainer = Color(0xFF0B2E4A),
    secondary = Color(0xFF55657A),
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFE3EAF3),
    onSecondaryContainer = Color(0xFF1B2838),
    tertiary = LemoColors.Accent,
    onTertiary = LemoColors.Ink,
    background = Color(0xFFF3F6FA),
    onBackground = LemoColors.Ink,
    surface = Color(0xFFF3F6FA),
    onSurface = LemoColors.Ink,
    surfaceVariant = Color(0xFFE6EDF6),
    onSurfaceVariant = Color(0xFF55657A),
    surfaceContainerLowest = Color.White,
    surfaceContainerLow = Color(0xFFF8FAFD),
    surfaceContainer = Color.White,
    surfaceContainerHigh = Color(0xFFEDF2F8),
    surfaceContainerHighest = Color(0xFFE4EBF4),
    outline = Color(0xFFA7B2C1),
    outlineVariant = Color(0xFFDCE3EC),
    error = Color(0xFFB3261E),
    onError = Color.White,
    errorContainer = Color(0xFFFCE4E2),
    onErrorContainer = Color(0xFF6B1410),
)

private val DarkScheme = darkColorScheme(
    primary = LemoColors.Accent,
    onPrimary = Color(0xFF04223A),
    primaryContainer = Color(0xFF123F5E),
    onPrimaryContainer = Color(0xFFD3EEFF),
    secondary = Color(0xFF9FB0C4),
    onSecondary = Color(0xFF15202D),
    secondaryContainer = Color(0xFF232D3A),
    onSecondaryContainer = Color(0xFFE1E9F3),
    tertiary = Color(0xFF7FD8FF),
    onTertiary = Color(0xFF04223A),
    background = Color(0xFF0E131B),
    onBackground = Color(0xFFE8F0FA),
    surface = Color(0xFF0E131B),
    onSurface = Color(0xFFE8F0FA),
    surfaceVariant = Color(0xFF1C2430),
    onSurfaceVariant = Color(0xFF9FB0C4),
    surfaceContainerLowest = Color(0xFF0A0E14),
    surfaceContainerLow = Color(0xFF131923),
    surfaceContainer = Color(0xFF171E29),
    surfaceContainerHigh = Color(0xFF1E2632),
    surfaceContainerHighest = Color(0xFF26303D),
    outline = Color(0xFF4A5668),
    outlineVariant = Color(0xFF29323F),
    error = Color(0xFFFF8A80),
    onError = Color(0xFF450A0A),
    errorContainer = Color(0xFF4A1715),
    onErrorContainer = Color(0xFFFFDAD6),
)

private val base = Typography()

private val LemoTypography = base.copy(
    headlineSmall = base.headlineSmall.copy(fontWeight = FontWeight.SemiBold, fontSize = 24.sp, lineHeight = 30.sp),
    titleLarge = base.titleLarge.copy(fontWeight = FontWeight.SemiBold, fontSize = 20.sp, lineHeight = 26.sp),
    titleMedium = base.titleMedium.copy(fontWeight = FontWeight.SemiBold, fontSize = 16.sp, lineHeight = 22.sp),
    titleSmall = base.titleSmall.copy(fontWeight = FontWeight.SemiBold),
    bodyLarge = TextStyle(fontSize = 16.sp, lineHeight = 23.sp, letterSpacing = 0.1.sp),
    bodyMedium = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, letterSpacing = 0.1.sp),
    labelLarge = base.labelLarge.copy(fontWeight = FontWeight.SemiBold),
)

private val LemoShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(12.dp),
    medium = RoundedCornerShape(16.dp),
    large = RoundedCornerShape(22.dp),
    extraLarge = RoundedCornerShape(28.dp),
)

/** Tema Material 3 con la paleta de Lemo; sigue el modo claro/oscuro del sistema. */
@Composable
fun LemoTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = if (isSystemInDarkTheme()) DarkScheme else LightScheme,
        typography = LemoTypography,
        shapes = LemoShapes,
        content = content,
    )
}
