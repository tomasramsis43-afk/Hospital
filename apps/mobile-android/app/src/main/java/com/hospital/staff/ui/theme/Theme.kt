package com.hospital.staff.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.hospital.staff.R

/*
 * The hospital's identity (.claude/CLAUDE.md, apps/web/assets/css/tokens.css): one blue accent,
 * translucent glass panels over a soft blue wallpaper, bright 1px glass edges, 8dp controls,
 * 16–18dp panels, IBM Plex Sans Arabic. Light and dark are both complete.
 */

private val Accent = Color(0xFF0A63D1)
private val AccentDarkText = Color(0xFF4DA3FF)

@Immutable
data class HospitalColors(
    val accent: Color,
    val text: Color,
    val textSecondary: Color,
    val border: Color,
    val borderStrong: Color,
    val glass: Color,
    val glassEdge: Color,
    val wallpaperTop: Color,
    val wallpaperMid: Color,
    val wallpaperBottom: Color,
    val success: Color,
    val successBg: Color,
    val warning: Color,
    val warningBg: Color,
    val danger: Color,
    val dangerBg: Color,
    val infoBg: Color,
    val isDark: Boolean
)

private val LightColors = HospitalColors(
    accent = Accent,
    text = Color(0xFF1D1D1F),
    textSecondary = Color(0xFF636366),
    border = Color(0xFFE5E5EA),
    borderStrong = Color(0xFFD2D2D7),
    glass = Color(0xBFFFFFFF),
    glassEdge = Color(0xCCFFFFFF),
    wallpaperTop = Color(0xFFDCE9FB),
    wallpaperMid = Color(0xFFF0F5FC),
    wallpaperBottom = Color(0xFFF5F5F7),
    success = Color(0xFF1B6B34),
    successBg = Color(0xFFE3F2E7),
    warning = Color(0xFF8A4B00),
    warningBg = Color(0xFFFCEFD9),
    danger = Color(0xFFA4161A),
    dangerBg = Color(0xFFFBE4E4),
    infoBg = Color(0xFFE2EDFB),
    isDark = false
)

private val DarkColors = HospitalColors(
    accent = AccentDarkText,
    text = Color(0xFFF5F5F7),
    textSecondary = Color(0xFFAEAEB2),
    border = Color(0xFF3A3A3C),
    borderStrong = Color(0xFF48484A),
    glass = Color(0x992C2C2E),
    glassEdge = Color(0x26FFFFFF),
    wallpaperTop = Color(0xFF0D1F36),
    wallpaperMid = Color(0xFF14171C),
    wallpaperBottom = Color(0xFF111113),
    success = Color(0xFF6FD08C),
    successBg = Color(0xFF16301F),
    warning = Color(0xFFFFB861),
    warningBg = Color(0xFF3A2A12),
    danger = Color(0xFFFF8A8A),
    dangerBg = Color(0xFF3D1718),
    infoBg = Color(0xFF15273F),
    isDark = true
)

val LocalHospitalColors = staticCompositionLocalOf { LightColors }

val PlexArabic = FontFamily(
    Font(R.font.ibm_plex_sans_arabic_regular, FontWeight.Normal),
    Font(R.font.ibm_plex_sans_arabic_medium, FontWeight.Medium),
    Font(R.font.ibm_plex_sans_arabic_semibold, FontWeight.SemiBold),
    Font(R.font.ibm_plex_sans_arabic_bold, FontWeight.Bold)
)

private fun style(size: Int, weight: FontWeight, line: Int) =
    TextStyle(fontFamily = PlexArabic, fontSize = size.sp, fontWeight = weight, lineHeight = line.sp)

private val AppTypography = Typography(
    displaySmall = style(30, FontWeight.SemiBold, 40),
    headlineMedium = style(24, FontWeight.SemiBold, 32),
    headlineSmall = style(20, FontWeight.SemiBold, 28),
    titleLarge = style(19, FontWeight.SemiBold, 27),
    titleMedium = style(16, FontWeight.SemiBold, 24),
    titleSmall = style(14, FontWeight.Medium, 21),
    bodyLarge = style(16, FontWeight.Normal, 25),
    bodyMedium = style(14, FontWeight.Normal, 22),
    bodySmall = style(12, FontWeight.Normal, 18),
    labelLarge = style(14, FontWeight.Medium, 20),
    labelMedium = style(12, FontWeight.Medium, 17),
    labelSmall = style(11, FontWeight.Medium, 15)
)

private val AppShapes = Shapes(
    extraSmall = RoundedCornerShape(6.dp),
    small = RoundedCornerShape(8.dp),
    medium = RoundedCornerShape(12.dp),
    large = RoundedCornerShape(18.dp),
    extraLarge = RoundedCornerShape(24.dp)
)

@Composable
fun HospitalTheme(darkTheme: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val c = if (darkTheme) DarkColors else LightColors
    val scheme = if (darkTheme) darkColorScheme(
        primary = c.accent, onPrimary = Color(0xFF00213F), primaryContainer = Color(0xFF16365E), onPrimaryContainer = Color(0xFFD5E6FF),
        // Selected segments, chips and the tab indicator use the accent tint, never Material's purple.
        secondaryContainer = Color(0xFF16365E), onSecondaryContainer = Color(0xFFD5E6FF), tertiary = c.accent,
        secondary = c.accent, background = c.wallpaperBottom, onBackground = c.text, surface = Color(0xFF1C1C1E), onSurface = c.text,
        surfaceVariant = Color(0xFF2C2C2E), onSurfaceVariant = c.textSecondary, outline = c.borderStrong, outlineVariant = c.border,
        error = c.danger, onError = Color(0xFF3D0B0C), errorContainer = c.dangerBg, onErrorContainer = c.danger,
        surfaceContainer = Color(0xFF232325), surfaceContainerHigh = Color(0xFF2C2C2E), surfaceContainerHighest = Color(0xFF353537),
        surfaceContainerLow = Color(0xFF1C1C1E), surfaceContainerLowest = Color(0xFF111113)
    ) else lightColorScheme(
        primary = c.accent, onPrimary = Color.White, primaryContainer = Color(0xFFD9E8FC), onPrimaryContainer = Color(0xFF053A7C),
        secondaryContainer = Color(0xFFD9E8FC), onSecondaryContainer = Color(0xFF053A7C), tertiary = c.accent,
        secondary = c.accent, background = c.wallpaperBottom, onBackground = c.text, surface = Color.White, onSurface = c.text,
        surfaceVariant = Color(0xFFF2F2F7), onSurfaceVariant = c.textSecondary, outline = c.borderStrong, outlineVariant = c.border,
        error = c.danger, onError = Color.White, errorContainer = c.dangerBg, onErrorContainer = c.danger,
        surfaceContainer = Color(0xFFF7F7FA), surfaceContainerHigh = Color(0xFFF2F2F7), surfaceContainerHighest = Color(0xFFEDEDF2),
        surfaceContainerLow = Color(0xFFFAFAFC), surfaceContainerLowest = Color.White
    )
    CompositionLocalProvider(LocalHospitalColors provides c) {
        MaterialTheme(colorScheme = scheme, typography = AppTypography, shapes = AppShapes, content = content)
    }
}

object Hc {
    val colors: HospitalColors @Composable get() = LocalHospitalColors.current
}
