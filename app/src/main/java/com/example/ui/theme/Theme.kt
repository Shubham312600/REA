package com.example.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.example.core.model.ThemeMode

@Immutable
data class WorkstationStatusColors(
    val ready: Color,
    val readyContainer: Color,
    val caution: Color,
    val cautionContainer: Color,
    val info: Color,
    val infoContainer: Color,
    val heroGlowStart: Color,
    val heroGlowEnd: Color,
)

@Immutable
data class SyntaxHighlightColors(
    val keyword: Color,
    val type: Color,
    val stringLiteral: Color,
    val number: Color,
    val comment: Color,
    val annotation: Color,
    val opcode: Color,
    val register: Color,
    val searchMatchBackground: Color,
)

val LocalWorkstationStatusColors = staticCompositionLocalOf {
    WorkstationStatusColors(
        ready = EmeraldReadyDark,
        readyContainer = EmeraldReadyContainerDark,
        caution = AmberCautionDark,
        cautionContainer = AmberCautionContainerDark,
        info = SkyInfoDark,
        infoContainer = SkyInfoContainerDark,
        heroGlowStart = VioletContainerDark,
        heroGlowEnd = NavySurfaceContainer,
    )
}

val LocalSyntaxHighlightColors = staticCompositionLocalOf {
    SyntaxHighlightColors(
        keyword = SyntaxKeywordDark,
        type = SyntaxTypeDark,
        stringLiteral = SyntaxStringDark,
        number = SyntaxNumberDark,
        comment = SyntaxCommentDark,
        annotation = SyntaxAnnotationDark,
        opcode = SyntaxOpcodeDark,
        register = SyntaxRegisterDark,
        searchMatchBackground = SyntaxSearchBgDark,
    )
}

private val DarkWorkstationColorScheme = darkColorScheme(
    primary = VioletPrimaryDark,
    onPrimary = OnVioletPrimaryDark,
    primaryContainer = VioletContainerDark,
    onPrimaryContainer = OnVioletContainerDark,
    secondary = SlateSecondaryDark,
    onSecondary = OnSlateSecondaryDark,
    secondaryContainer = SlateContainerDark,
    onSecondaryContainer = OnSlateSecondaryContainerDark,
    tertiary = CyanTertiaryDark,
    onTertiary = OnCyanTertiaryDark,
    tertiaryContainer = CyanContainerDark,
    onTertiaryContainer = OnCyanContainerDark,
    background = NavyCanvas,
    onBackground = InkPrimaryDark,
    surface = NavySurface,
    onSurface = InkPrimaryDark,
    surfaceVariant = NavySurfaceVariant,
    onSurfaceVariant = InkSecondaryDark,
    surfaceContainerLowest = NavyCanvas,
    surfaceContainerLow = NavySurfaceContainerLow,
    surfaceContainer = NavySurfaceContainer,
    surfaceContainerHigh = NavySurfaceContainerHigh,
    outline = NavyOutline,
    outlineVariant = NavyOutlineVariant,
    error = ErrorDark,
    onError = OnErrorDark,
    errorContainer = ErrorContainerDark,
    onErrorContainer = OnErrorContainerDark,
)

private val LightWorkstationColorScheme = lightColorScheme(
    primary = VioletPrimaryLight,
    onPrimary = OnVioletPrimaryLight,
    primaryContainer = VioletContainerLight,
    onPrimaryContainer = OnVioletContainerLight,
    secondary = SlateSecondaryLight,
    onSecondary = OnSlateSecondaryLight,
    secondaryContainer = SlateContainerLight,
    onSecondaryContainer = OnSlateSecondaryContainerLight,
    tertiary = CyanTertiaryLight,
    onTertiary = OnCyanTertiaryLight,
    tertiaryContainer = CyanContainerLight,
    onTertiaryContainer = OnCyanContainerLight,
    background = LightCanvas,
    onBackground = InkPrimaryLight,
    surface = LightSurface,
    onSurface = InkPrimaryLight,
    surfaceVariant = LightSurfaceVariant,
    onSurfaceVariant = InkSecondaryLight,
    surfaceContainerLowest = LightSurface,
    surfaceContainerLow = LightSurfaceContainerLow,
    surfaceContainer = LightSurfaceContainer,
    surfaceContainerHigh = LightSurfaceContainerHigh,
    outline = LightOutline,
    outlineVariant = LightOutlineVariant,
    error = ErrorLight,
    onError = OnErrorLight,
    errorContainer = ErrorContainerLight,
    onErrorContainer = OnErrorContainerLight,
)

private val DarkStatusColors = WorkstationStatusColors(
    ready = EmeraldReadyDark,
    readyContainer = EmeraldReadyContainerDark,
    caution = AmberCautionDark,
    cautionContainer = AmberCautionContainerDark,
    info = SkyInfoDark,
    infoContainer = SkyInfoContainerDark,
    heroGlowStart = VioletContainerDark,
    heroGlowEnd = NavySurfaceContainerLow,
)

private val LightStatusColors = WorkstationStatusColors(
    ready = EmeraldReadyLight,
    readyContainer = EmeraldReadyContainerLight,
    caution = AmberCautionLight,
    cautionContainer = AmberCautionContainerLight,
    info = SkyInfoLight,
    infoContainer = SkyInfoContainerLight,
    heroGlowStart = VioletContainerLight,
    heroGlowEnd = LightSurfaceContainerLow,
)

private val DarkSyntaxColors = SyntaxHighlightColors(
    keyword = SyntaxKeywordDark,
    type = SyntaxTypeDark,
    stringLiteral = SyntaxStringDark,
    number = SyntaxNumberDark,
    comment = SyntaxCommentDark,
    annotation = SyntaxAnnotationDark,
    opcode = SyntaxOpcodeDark,
    register = SyntaxRegisterDark,
    searchMatchBackground = SyntaxSearchBgDark,
)

private val LightSyntaxColors = SyntaxHighlightColors(
    keyword = SyntaxKeywordLight,
    type = SyntaxTypeLight,
    stringLiteral = SyntaxStringLight,
    number = SyntaxNumberLight,
    comment = SyntaxCommentLight,
    annotation = SyntaxAnnotationLight,
    opcode = SyntaxOpcodeLight,
    register = SyntaxRegisterLight,
    searchMatchBackground = SyntaxSearchBgLight,
)

val WorkstationShapes = Shapes(
    small = RoundedCornerShape(8.dp),
    medium = RoundedCornerShape(12.dp),
    large = RoundedCornerShape(16.dp),
)

@Composable
fun shouldUseDarkTheme(themeMode: ThemeMode): Boolean = when (themeMode) {
    ThemeMode.DARK -> true
    ThemeMode.LIGHT -> false
    ThemeMode.SYSTEM -> isSystemInDarkTheme()
}

@Composable
fun ApkInspectorTheme(
    themeMode: ThemeMode = ThemeMode.DARK,
    content: @Composable () -> Unit,
) {
    val isDark = shouldUseDarkTheme(themeMode)
    val colorScheme = if (isDark) DarkWorkstationColorScheme else LightWorkstationColorScheme
    val statusColors = if (isDark) DarkStatusColors else LightStatusColors
    val syntaxColors = if (isDark) DarkSyntaxColors else LightSyntaxColors

    CompositionLocalProvider(
        LocalWorkstationStatusColors provides statusColors,
        LocalSyntaxHighlightColors provides syntaxColors,
    ) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = AppTypography,
            shapes = WorkstationShapes,
            content = content,
        )
    }
}

// Preserve backwards-compatible wrapper name
@Composable
fun MyApplicationTheme(
    darkTheme: Boolean = true,
    content: @Composable () -> Unit,
) {
    ApkInspectorTheme(
        themeMode = if (darkTheme) ThemeMode.DARK else ThemeMode.LIGHT,
        content = content,
    )
}
