package net.techsquare.dotconnect.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import net.techsquare.dotconnect.model.DueLevel
import net.techsquare.dotconnect.model.Item
import net.techsquare.dotconnect.model.dueBadge
import java.time.LocalDate

// デスクトップ版の CSS のクラスに当たる小さな部品。

/** .todo-check。見た目は小さくても、指で押せる広さを取る。 */
@Composable
fun RoundCheck(checked: Boolean, label: String, onToggle: () -> Unit) {
    val p = LocalPalette.current
    Box(
        Modifier.size(44.dp, 48.dp).semantics { contentDescription = label }.toggleable(checked, role = Role.Checkbox) { onToggle() },
        Alignment.Center,
    ) {
        val circle = Modifier.size(20.dp)
        Box(
            if (checked) circle.background(p.done, CircleShape) else circle.border(1.5.dp, p.textFaint, CircleShape),
            Alignment.Center,
        ) { if (checked) Text("✓", color = p.onAccent, fontSize = 11.sp, lineHeight = 11.sp, fontWeight = FontWeight.Bold) }
    }
}

/** .btn / .btn-accent */
@Composable
fun Btn(onClick: () -> Unit, modifier: Modifier = Modifier, accent: Boolean = false, enabled: Boolean = true, content: @Composable RowScope.() -> Unit) {
    val p = LocalPalette.current
    val container = if (accent) p.accent else p.bgRaise
    Button(
        onClick, modifier.defaultMinSize(minHeight = 36.dp), enabled, RoundedCornerShape(6.dp),
        ButtonDefaults.buttonColors(container, if (accent) p.onAccent else p.text, container.copy(alpha = .45f), p.textFaint),
        border = BorderStroke(1.dp, if (accent) Color.Transparent else p.border),
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp), content = content,
    )
}

/** .chip(どれか1つを選ぶ) */
@Composable
fun Chip(text: String, selected: Boolean, onClick: () -> Unit) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(16.dp)
    Text(
        text,
        Modifier.clip(shape).background(if (selected) p.accentDim else Color.Transparent)
            .border(1.dp, if (selected) p.accent else p.border, shape)
            .selectable(selected, role = Role.RadioButton, onClick = onClick).padding(horizontal = 14.dp, vertical = 8.dp),
        color = if (selected) p.accent else p.textDim, fontSize = 13.sp, fontWeight = FontWeight.Medium,
    )
}

/** color が無ければ、目立たせない破線のバッジ。 */
@Composable
private fun Badge(text: String, color: Color?, quiet: Color = LocalPalette.current.textFaint) {
    val border = LocalPalette.current.border
    val shape = RoundedCornerShape(8.dp)
    val frame = if (color != null) {
        Modifier.background(color.copy(alpha = .16f), shape).border(1.dp, color.copy(alpha = .4f), shape)
    } else {
        Modifier.drawBehind {
            val dash = PathEffect.dashPathEffect(floatArrayOf(3.dp.toPx(), 2.dp.toPx()))
            drawRoundRect(border, cornerRadius = CornerRadius(8.dp.toPx()), style = Stroke(1.dp.toPx(), pathEffect = dash))
        }
    }
    Text(
        text, frame.padding(horizontal = 7.dp, vertical = 1.dp), color = color ?: quiet, maxLines = 1,
        fontSize = 11.sp, lineHeight = 16.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace,
    )
}

/** 緊急度・重要度。両方 1(既定)なら出さない。 */
@Composable
fun PriorityBadge(todo: Item) {
    if (todo.urgency <= 1 && todo.importance <= 1) return
    val p = LocalPalette.current
    val color = when (maxOf(todo.urgency, todo.importance)) {
        5 -> p.blocked
        4 -> p.orange
        3 -> p.working
        else -> null
    }
    Badge("緊${todo.urgency} 重${todo.importance}", color, p.textDim)
}

@Composable
fun DueBadge(todo: Item, day: LocalDate) {
    val (label, level) = dueBadge(todo, day) ?: return
    val p = LocalPalette.current
    Badge(label, when (level) { DueLevel.Overdue -> p.blocked; DueLevel.Soon -> p.working; DueLevel.Normal -> null })
}

@Composable
fun milestoneColor(milestone: Item): Color {
    val rgb = milestone.string("color").removePrefix("#").takeIf { it.length == 6 }?.toLongOrNull(16)
    return if (rgb != null) Color(0xFF000000 or rgb) else LocalPalette.current.textDim
}

@Composable
fun MilestoneChip(milestone: Item) {
    val color = milestoneColor(milestone)
    Row(
        Modifier.background(color.copy(alpha = .14f), RoundedCornerShape(10.dp)).padding(horizontal = 9.dp, vertical = 1.dp),
        Arrangement.spacedBy(5.dp), Alignment.CenterVertically,
    ) {
        Box(Modifier.size(6.dp).background(color, RoundedCornerShape(2.dp)))
        Text(milestone.title, color = color, fontSize = 11.sp, lineHeight = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
