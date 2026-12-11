package app.lemo.android.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// Paleta morada de «cristal líquido» (la misma del escritorio, src/renderer/styles.css): violeta
// #A77BFF, orquídea #D86BFF y tinta #1E1335. Las superficies de cristal están en Glass.kt; aquí van
// los colores opacos que usan los diálogos, menús y campos.
object LemoColors {
    val Accent = Color(0xFFA77BFF)
    val AccentDeep = Color(0xFF7A45F0)
    val Orchid = Color(0xFFD86BFF)
    val Ink = Color(0xFF1E1335)
}

private val LightScheme = lightColorScheme(
    primary = LemoColors.AccentDeep,
    onPrimary = Color.White,
    primaryContainer = Color(0xFFE9DDFF),
    onPrimaryContainer = Color(0xFF2B0F66),
    secondary = Color(0xFF6A5C8A),
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFEDE6FA),
    onSecondaryContainer = Color(0xFF261A3D),
    tertiary = Color(0xFFA834C9),
    onTertiary = Color.White,
    tertiaryContainer = Color(0xFFF8D8FF),
    onTertiaryContainer = Color(0xFF3D0650),
    background = Color(0xFFF4EEFF),
    onBackground = LemoColors.Ink,
    surface = Color(0xFFF7F2FF),
    onSurface = LemoColors.Ink,
    surfaceVariant = Color(0xFFEAE2F8),
    onSurfaceVariant = Color(0xFF615677),
    surfaceContainerLowest = Color.White,
    surfaceContainerLow = Color(0xFFFBF8FF),
    surfaceContainer = Color(0xFFF8F4FF),
    surfaceContainerHigh = Color(0xFFF2ECFC),
    surfaceContainerHighest = Color(0xFFEAE3F7),
    outline = Color(0xFFA699BE),
    outlineVariant = Color(0xFFDCD2EC),
    error = Color(0xFFB3261E),
    onError = Color.White,
    errorContainer = Color(0xFFFCE4E2),
    onErrorContainer = Color(0xFF6B1410),
)

private val DarkScheme = darkColorScheme(
    primary = Color(0xFFC3A4FF),
    onPrimary = Color(0xFF240A5C),
    primaryContainer = Color(0xFF3E2678),
    onPrimaryContainer = Color(0xFFEDE1FF),
    secondary = Color(0xFFC6B8E6),
    onSecondary = Color(0xFF241A3A),
    secondaryContainer = Color(0xFF2E2347),
    onSecondaryContainer = Color(0xFFEAE0FF),
    tertiary = Color(0xFFF0A8FF),
    onTertiary = Color(0xFF45065A),
    tertiaryContainer = Color(0xFF5B2370),
    onTertiaryContainer = Color(0xFFFFD9FF),
    background = Color(0xFF0D0820),
    onBackground = Color(0xFFF2ECFF),
    surface = Color(0xFF120B26),
    onSurface = Color(0xFFF2ECFF),
    surfaceVariant = Color(0xFF241A3D),
    onSurfaceVariant = Color(0xFFB9AED6),
    surfaceContainerLowest = Color(0xFF09051A),
    surfaceContainerLow = Color(0xFF140D2B),
    surfaceContainer = Color(0xFF1A1236),
    surfaceContainerHigh = Color(0xFF22183F),
    surfaceContainerHighest = Color(0xFF2B204C),
    outline = Color(0xFF6E6290),
    outlineVariant = Color(0xFF342A52),
    error = Color(0xFFFF8A9A),
    onError = Color(0xFF4A0A16),
    errorContainer = Color(0xFF4F1726),
    onErrorContainer = Color(0xFFFFD9DE),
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

/** Tema Material 3 con la paleta morada de Lemo y su cristal; sigue el modo claro/oscuro del sistema. */
@Composable
fun LemoTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    CompositionLocalProvider(LocalGlass provides if (dark) DarkGlass else LightGlass) {
        MaterialTheme(
            colorScheme = if (dark) DarkScheme else LightScheme,
            typography = LemoTypography,
            shapes = LemoShapes,
            content = content,
        )
    }
}
