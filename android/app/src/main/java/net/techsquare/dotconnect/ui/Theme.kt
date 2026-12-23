package net.techsquare.dotconnect.ui

import android.app.UiModeManager
import android.content.Context
import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.edit

/** 明るさの選択。 */
enum class Appearance(val label: String) {
    System("端末に合わせる"), Light("ライト"), Dark("ダーク");

    companion object {
        private const val PREFS = "appearance"

        fun load(context: Context): Appearance {
            val name = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("mode", null)
            return entries.find { it.name == name } ?: System
        }

        fun save(context: Context, appearance: Appearance) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit { putString("mode", appearance.name) }
            // 起動直後、画面が描かれる前に OS が出す背景にも効かせる(Android 12 以上)。
            if (Build.VERSION.SDK_INT >= 31) {
                context.getSystemService(UiModeManager::class.java).setApplicationNightMode(
                    when (appearance) {
                        System -> UiModeManager.MODE_NIGHT_AUTO
                        Light -> UiModeManager.MODE_NIGHT_NO
                        Dark -> UiModeManager.MODE_NIGHT_YES
                    },
                )
            }
        }
    }
}

/** デスクトップ版 public/index.html の :root と同じ色。名前もそろえる。 */
data class Palette(
    val bg: Color, val bgRaise: Color, val bgHover: Color, val border: Color,
    val text: Color, val textDim: Color, val textFaint: Color, val accentDim: Color,
) {
    val accent = Color(0xFF3FB6A8)
    val onAccent = Color(0xFF06231F)
    val working = Color(0xFFE3B341)
    val done = Color(0xFF4AC26B)
    val blocked = Color(0xFFF85149)
    val orange = Color(0xFFF0A35E)
}

val DarkPalette = Palette(
    bg = Color(0xFF0E1116), bgRaise = Color(0xFF161B22), bgHover = Color(0xFF1C2330), border = Color(0xFF2A3140),
    text = Color(0xFFDCE3EC), textDim = Color(0xFF8B96A5), textFaint = Color(0xFF5C6674), accentDim = Color(0x243FB6A8),
)
val LightPalette = Palette(
    bg = Color(0xFFF4F6F9), bgRaise = Color(0xFFFFFFFF), bgHover = Color(0xFFEEF1F6), border = Color(0xFFD7DDE6),
    text = Color(0xFF1C2330), textDim = Color(0xFF5C6674), textFaint = Color(0xFF98A2B0), accentDim = Color(0x1F3FB6A8),
)

val LocalPalette = staticCompositionLocalOf { LightPalette }

// Material の部品(シート・日付や時刻の選択・メニュー)にも同じ色を行き渡らせる。
private fun scheme(p: Palette, dark: Boolean) = (if (dark) darkColorScheme() else lightColorScheme()).copy(
    primary = p.accent, onPrimary = p.onAccent, primaryContainer = p.accent, onPrimaryContainer = p.onAccent,
    secondary = p.accent, onSecondary = p.onAccent, secondaryContainer = p.accentDim, onSecondaryContainer = p.accent,
    tertiary = p.accent, onTertiary = p.onAccent, tertiaryContainer = p.accentDim, onTertiaryContainer = p.accent,
    background = p.bg, onBackground = p.text, surface = p.bg, onSurface = p.text, surfaceTint = p.bgRaise,
    surfaceVariant = p.bgHover, onSurfaceVariant = p.textDim,
    surfaceContainerLowest = p.bg, surfaceContainerLow = p.bgRaise, surfaceContainer = p.bgRaise,
    surfaceContainerHigh = p.bgRaise, surfaceContainerHighest = p.bgHover,
    outline = p.border, outlineVariant = p.border, error = p.blocked,
)

private val typography = Typography().run {
    copy(
        bodyLarge = bodyLarge.copy(fontSize = 15.sp, letterSpacing = 0.sp),
        labelLarge = labelLarge.copy(fontSize = 13.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 0.sp),
    )
}
private val shapes = Shapes(
    extraSmall = RoundedCornerShape(6.dp), small = RoundedCornerShape(6.dp), medium = RoundedCornerShape(8.dp),
    large = RoundedCornerShape(8.dp), extraLarge = RoundedCornerShape(12.dp),
)

@Composable
fun Appearance.isDark(): Boolean = when (this) {
    Appearance.System -> isSystemInDarkTheme()
    Appearance.Light -> false
    Appearance.Dark -> true
}

@Composable
fun DotConnectTheme(appearance: Appearance = Appearance.System, content: @Composable () -> Unit) {
    val dark = appearance.isDark()
    val palette = if (dark) DarkPalette else LightPalette
    CompositionLocalProvider(LocalPalette provides palette) {
        MaterialTheme(scheme(palette, dark), shapes = shapes, typography = typography, content = content)
    }
}
