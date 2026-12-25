package net.techsquare.dotconnect.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.unit.dp
import net.techsquare.dotconnect.model.DESCRIPTION_MAX_LENGTH
import net.techsquare.dotconnect.model.Draft
import net.techsquare.dotconnect.model.Item
import net.techsquare.dotconnect.model.TITLE_MAX_LENGTH
import net.techsquare.dotconnect.model.buildWrite
import net.techsquare.dotconnect.model.dispatchStatus
import net.techsquare.dotconnect.model.toggleDone
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Sheet(onClose: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    ModalBottomSheet(onClose, sheetState = rememberBottomSheetState(SheetValue.Hidden, setOf(SheetValue.Hidden, SheetValue.Expanded))) {
        Column(
            Modifier.verticalScroll(rememberScrollState()).imePadding().padding(horizontal = 16.dp).padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            content = content,
        )
    }
}

@Composable
private fun TitleField(value: String, modifier: Modifier = Modifier, onChange: (String) -> Unit) =
    OutlinedTextField(value, { onChange(it.replace('\n', ' ').take(TITLE_MAX_LENGTH)) }, modifier.fillMaxWidth(), label = { Text("タイトル") })

@Composable
private fun DescriptionField(value: String, limit: Int = DESCRIPTION_MAX_LENGTH, onChange: (String) -> Unit) =
    OutlinedTextField(value, { onChange(it.take(limit)) }, Modifier.fillMaxWidth(), label = { Text("説明") }, minLines = 3, maxLines = 10)

@Composable
fun AddSheet(draft: Draft, actions: HomeActions) {
    var title by rememberSaveable(draft) { mutableStateOf(draft.title) }
    var description by rememberSaveable(draft) { mutableStateOf(draft.description) }
    var today by rememberSaveable(draft) { mutableStateOf(draft.today) }
    val focus = remember { FocusRequester() }
    Sheet({ actions.openDraft(null) }) {
        TitleField(title, Modifier.focusRequester(focus)) { title = it }
        DescriptionField(description) { description = it }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(today, { today = it })
            Text("今日やることに入れる")
        }
        Btn(
            {
                actions.add(title.trim(), description.trim(), today)
                actions.openDraft(null)
            },
            Modifier.align(Alignment.End),
            accent = true, enabled = title.isNotBlank(),
        ) { Text("追加") }
        // 共有から来たときは中身が入っているので、キーボードを出さない。
        LaunchedEffect(draft) { if (draft.title.isEmpty()) focus.requestFocus() }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EditSheet(todo: Item, milestones: List<Item>, canDispatch: Boolean, actions: HomeActions, onClose: () -> Unit) {
    // 入力中に他の端末の変更が届いても、打った内容は変えない(キーは id だけ)。
    var title by rememberSaveable(todo.id) { mutableStateOf(todo.title) }
    var description by rememberSaveable(todo.id) { mutableStateOf(todo.description) }
    var milestoneId by rememberSaveable(todo.id) { mutableStateOf(todo.milestoneId) }
    var dueDate by rememberSaveable(todo.id) { mutableStateOf(todo.dueDate) }
    var urgency by rememberSaveable(todo.id) { mutableStateOf(todo.urgency) }
    var importance by rememberSaveable(todo.id) { mutableStateOf(todo.importance) }
    var picking by remember { mutableStateOf(false) }
    var confirmingDispatch by remember { mutableStateOf(false) }
    val related by remember(todo.id) { actions.related(todo) }.collectAsState(emptyList())

    Sheet(onClose) {
        TitleField(title) { title = it }
        DescriptionField(description, maxOf(DESCRIPTION_MAX_LENGTH, todo.description.length)) { description = it }
        // 完了・見送りのマイルストーンも、いま付いているものは選択肢に残す。
        val choices = milestones.filter { it.string("status") == "active" || it.id == todo.milestoneId }
        Select("マイルストーン", listOf(null to "なし") + choices.map { it.id to it.title }, milestoneId) { milestoneId = it }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Btn({ picking = true }) { Text("期限: ${dueDate ?: "なし"}") }
            if (dueDate != null) TextButton({ dueDate = null }) { Text("期限を外す") }
        }
        val levels = (1..5).map { it to when (it) { 1 -> "1(低)"; 5 -> "5(高)"; else -> "$it" } }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Select("緊急度", levels, urgency) { urgency = it }
            Select("重要度", levels, importance) { importance = it }
        }
        Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) {
            Btn({
                actions.write(listOf(toggleDone(todo, System.currentTimeMillis())))
                onClose()
            }) { Text(if (todo.done) "未完了に戻す" else "完了にする") }
            Btn(
                {
                    val changes = mapOf(
                        "title" to title.trim(), "description" to description.trim(), "milestoneId" to milestoneId,
                        "dueDate" to dueDate, "urgency" to urgency, "importance" to importance,
                    )
                    actions.write(listOf(buildWrite(todo.id, "todo", todo, changes, System.currentTimeMillis())))
                    onClose()
                },
                accent = true, enabled = title.isNotBlank(),
            ) { Text("保存") }
        }
        val dispatch = dispatchStatus(related, System.currentTimeMillis())
        if (canDispatch && !todo.done) {
            Btn({ confirmingDispatch = true }, enabled = dispatch?.waiting != true) { Text("▶ Rex に投入") }
        }
        if (dispatch != null) Meta(dispatch.text, warning = dispatch.failed)
        Related(related)
    }

    if (confirmingDispatch) {
        AlertDialog(
            { confirmingDispatch = false },
            confirmButton = {
                TextButton({
                    actions.dispatch(todo)
                    confirmingDispatch = false
                }) { Text("投入する") }
            },
            dismissButton = { TextButton({ confirmingDispatch = false }) { Text("やめる") } },
            // 保存していない編集は含まれない(Mac が持っている内容で投入する)。
            text = { Text("「${todo.title}」を Mac の Rex に投入します。Mac に保存されている作業ディレクトリとモデルで、すぐに始まります。") },
        )
    }

    if (picking) {
        val state = rememberDatePickerState(
            (dueDate?.let(LocalDate::parse) ?: LocalDate.now()).atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli(),
        )
        DatePickerDialog(
            { picking = false },
            confirmButton = {
                TextButton({
                    // 選んだ日は UTC の 0 時で返る。
                    dueDate = state.selectedDateMillis?.let { Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate().toString() }
                    picking = false
                }) { Text("決定") }
            },
            dismissButton = { TextButton({ picking = false }) { Text("やめる") } },
        ) { DatePicker(state) }
    }
}

@Composable
private fun <T> Select(label: String, options: List<Pair<T, String>>, selected: T, onSelect: (T) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Column {
        Btn({ open = true }) { Text("$label: ${options.find { it.first == selected }?.second ?: "なし"}") }
        DropdownMenu(open, { open = false }) {
            for ((value, text) in options) {
                DropdownMenuItem({ Text(text) }, {
                    onSelect(value)
                    open = false
                })
            }
        }
    }
}

private val SQL = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss")
private val DISPLAY = DateTimeFormatter.ofPattern("M/d HH:mm")

@Composable
private fun Related(items: List<Item>) {
    val uri = LocalUriHandler.current
    val prs = items.filter { it.kind == "pullRequest" && it.string("url").startsWith("https://github.com/") }
    if (prs.isNotEmpty()) Section("PullRequest")
    for (pr in prs) TextButton({ uri.openUri(pr.string("url")) }) { Text(pr.title.ifEmpty { pr.string("url") }) }

    val comments = items.filter { it.kind == "comment" }.sortedBy { it.string("createdAt") }
    if (comments.isNotEmpty()) Section("作業ログ")
    for (comment in comments) {
        Column {
            val at = runCatching {
                LocalDateTime.parse(comment.string("createdAt"), SQL).atOffset(ZoneOffset.UTC).atZoneSameInstant(ZoneId.systemDefault()).format(DISPLAY)
            }
            Meta(at.getOrDefault(""))
            Text(comment.string("body"))
        }
    }
}
