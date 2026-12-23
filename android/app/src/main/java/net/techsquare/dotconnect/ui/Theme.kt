package net.techsquare.dotconnect.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val dark = darkColorScheme(
    primary = Color(0xFF3FB6A8), onPrimary = Color(0xFF06211E), secondaryContainer = Color(0xFF1D3B38), onSecondaryContainer = Color(0xFFBFEAE4),
    background = Color(0xFF0E1116), onBackground = Color(0xFFDCE3EC), surface = Color(0xFF0E1116), onSurface = Color(0xFFDCE3EC),
    surfaceContainer = Color(0xFF161B22), surfaceContainerLow = Color(0xFF161B22), surfaceContainerHigh = Color(0xFF1C2330), surfaceContainerHighest = Color(0xFF1C2330),
    primaryContainer = Color(0xFF3FB6A8), onPrimaryContainer = Color(0xFF06211E),
    onSurfaceVariant = Color(0xFF8B96A5), outline = Color(0xFF5C6674), outlineVariant = Color(0xFF2A3140), error = Color(0xFFF85149),
)
private val light = lightColorScheme(
    primary = Color(0xFF1F7D72), onPrimary = Color.White, secondaryContainer = Color(0xFFCDEBE7), onSecondaryContainer = Color(0xFF0B3B36),
    background = Color(0xFFF4F6F9), onBackground = Color(0xFF1C2330), surface = Color(0xFFF4F6F9), onSurface = Color(0xFF1C2330),
    surfaceContainer = Color.White, surfaceContainerLow = Color.White, surfaceContainerHigh = Color.White, surfaceContainerHighest = Color.White,
    primaryContainer = Color(0xFF1F7D72), onPrimaryContainer = Color.White,
    onSurfaceVariant = Color(0xFF5C6674), outline = Color(0xFF98A2B0), outlineVariant = Color(0xFFD7DDE6), error = Color(0xFFC62828),
)

@Composable
fun DotConnectTheme(content: @Composable () -> Unit) =
    MaterialTheme(if (isSystemInDarkTheme()) dark else light, content = content)
