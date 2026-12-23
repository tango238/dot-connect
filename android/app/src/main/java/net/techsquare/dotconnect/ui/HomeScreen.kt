package net.techsquare.dotconnect.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.Flow
import net.techsquare.dotconnect.data.Snapshot
import net.techsquare.dotconnect.model.Draft
import net.techsquare.dotconnect.model.Item
import net.techsquare.dotconnect.model.Write
import net.techsquare.dotconnect.model.addToTodayWrites
import net.techsquare.dotconnect.model.filterTodos
import net.techsquare.dotconnect.model.moved
import net.techsquare.dotconnect.model.removeFromTodayWrite
import net.techsquare.dotconnect.model.reorderWrites
import net.techsquare.dotconnect.model.sortTodos
import net.techsquare.dotconnect.model.todayTodos
import net.techsquare.dotconnect.model.toggleDone
import net.techsquare.dotconnect.notify.ReminderSettings
import java.time.LocalTime

interface HomeActions {
    fun write(writes: List<Write>)
    fun add(title: String, description: String, today: Boolean)
    fun openDraft(draft: Draft?)
    fun messageShown()
    fun related(todo: Item): Flow<List<Item>>
    fun saveReminder(settings: ReminderSettings)
    fun signOut()
}

enum class Tab(val label: String, val title: String, val icon: String) {
    Today("今日", "今日やること", "☀"),
    Todos("TODO", "TODO", "☑"),
    Milestones("目標", "マイルストーン", "◆"),
    Settings("設定", "設定", "⚙"),
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    data: Snapshot,
    email: String,
    draft: Draft?,
    message: String?,
    reminder: ReminderSettings,
    actions: HomeActions,
) {
    var tab by rememberSaveable { mutableStateOf(Tab.Today) }
    var query by rememberSaveable { mutableStateOf("") }
    var editingId by rememberSaveable { mutableStateOf<String?>(null) }
    val snackbar = remember { SnackbarHostState() }
    LaunchedEffect(message) {
        if (message != null) {
            snackbar.showSnackbar(message)
            actions.messageShown()
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(tab.title) },
                actions = {
                    val status = when {
                        data.pending && data.offline -> "圏外(未送信あり)"
                        data.pending -> "送信中…"
                        data.offline -> "圏外"
                        else -> ""
                    }
                    Text(status, Modifier.padding(end = 16.dp), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                },
            )
        },
        bottomBar = {
            NavigationBar {
                for (item in Tab.entries) {
                    NavigationBarItem(tab == item, { tab = item }, icon = { Text(item.icon) }, label = { Text(item.label) })
                }
            }
        },
        floatingActionButton = {
            if (tab == Tab.Today || tab == Tab.Todos) {
                FloatingActionButton({ actions.openDraft(Draft("", "", today = tab == Tab.Today)) }) {
                    Text("＋", Modifier.semantics { contentDescription = "TODO を追加" }, style = MaterialTheme.typography.headlineSmall)
                }
            }
        },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            if (tab == Tab.Todos) {
                OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth().padding(horizontal = 16.dp), label = { Text("検索") }, singleLine = true)
            }
            LazyColumn(
                Modifier.fillMaxSize(),
                contentPadding = PaddingValues(16.dp, 12.dp, 16.dp, 88.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                when (tab) {
                    Tab.Today -> today(data, actions) { editingId = it }
                    Tab.Todos -> todos(data, query, actions) { editingId = it }
                    Tab.Milestones -> milestones(data)
                    Tab.Settings -> item { Settings(email, reminder, data.pending, actions) }
                }
            }
        }
    }

    if (draft != null) AddSheet(draft, actions)
    // 開いている間に他の端末で消されたら閉じる。
    data.todos.find { it.id == editingId }?.let { todo -> EditSheet(todo, data.milestones, actions) { editingId = null } }
}

private fun LazyListScope.today(data: Snapshot, actions: HomeActions, onOpen: (String) -> Unit) {
    val todos = todayTodos(data.todos, data.rows, data.day)
    val ids = todos.map { it.id }
    fun move(id: String, delta: Int) =
        actions.write(reorderWrites(data.rows, data.day, moved(ids, id, delta), System.currentTimeMillis()))
    if (todos.isEmpty()) item { Hint("まだありません。「＋」で追加するか、TODO の「今日へ」で足します。") }
    items(todos, key = { it.id }) { todo ->
        TodoRow(todo, data, actions, onOpen) {
            RowButton("↑", "上へ", ids.first() != todo.id) { move(todo.id, -1) }
            RowButton("↓", "下へ", ids.last() != todo.id) { move(todo.id, 1) }
            RowButton("✕", "今日から外す") { actions.write(listOf(removeFromTodayWrite(data.rows, data.day, todo.id, System.currentTimeMillis()))) }
        }
    }
}

private fun LazyListScope.todos(data: Snapshot, query: String, actions: HomeActions, onOpen: (String) -> Unit) {
    val listed = todayTodos(data.todos, data.rows, data.day).map { it.id }.toSet()
    val (done, open) = filterTodos(data.todos, query).partition { it.done }
    if (open.isEmpty()) item { Hint("未完了の TODO はありません。") }
    items(sortTodos(open), key = { it.id }) { todo ->
        TodoRow(todo, data, actions, onOpen) {
            if (todo.id !in listed) {
                TextButton({ actions.write(addToTodayWrites(data.todos, data.rows, data.day, todo.id, System.currentTimeMillis())) }) { Text("今日へ") }
            }
        }
    }
    if (done.isNotEmpty()) {
        item { Section("最近7日の完了") }
        items(done.sortedByDescending { it.string("completedAt") }, key = { it.id }) { TodoRow(it, data, actions, onOpen) {} }
    }
}

private fun LazyListScope.milestones(data: Snapshot) {
    if (data.milestones.isEmpty()) item { Hint("マイルストーンはありません。追加は Mac から行います。") }
    for ((status, label) in listOf("active" to "進行中", "skipped" to "見送り", "done" to "完了")) {
        val group = data.milestones.filter { it.string("status") == status }
        if (group.isEmpty()) continue
        item { Section(label) }
        items(group, key = { it.id }) { milestone ->
            val open = data.todos.count { it.milestoneId == milestone.id && !it.done }
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp)) {
                    Text(milestone.title, style = MaterialTheme.typography.titleMedium)
                    Meta(listOfNotNull(milestone.stringOrNull("targetDate")?.let { "期限 $it" }, "未完了 ${open}件").joinToString("  "))
                    if (milestone.description.isNotEmpty()) Text(milestone.description, Modifier.padding(top = 8.dp))
                }
            }
        }
    }
}

@Composable
private fun TodoRow(todo: Item, data: Snapshot, actions: HomeActions, onOpen: (String) -> Unit, buttons: @Composable () -> Unit) {
    val overdue = !todo.done && todo.dueDate != null && todo.dueDate!! < data.day.toString()
    Card(Modifier.fillMaxWidth()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(
                todo.done,
                { actions.write(listOf(toggleDone(todo, System.currentTimeMillis()))) },
                Modifier.semantics { contentDescription = "${todo.title} を完了" },
            )
            Column(Modifier.weight(1f).clickable { onOpen(todo.id) }.padding(vertical = 12.dp)) {
                Text(
                    todo.title,
                    color = if (todo.done) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
                    textDecoration = if (todo.done) TextDecoration.LineThrough else null,
                )
                val meta = listOfNotNull(
                    "緊${todo.urgency} 重${todo.importance}".takeIf { todo.urgency > 1 || todo.importance > 1 },
                    todo.dueDate?.let { "期限 $it" + if (overdue) "(超過)" else "" },
                    data.milestones.find { it.id == todo.milestoneId }?.title,
                )
                if (meta.isNotEmpty()) Meta(meta.joinToString("  "), overdue)
            }
            buttons()
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Settings(email: String, reminder: ReminderSettings, pending: Boolean, actions: HomeActions) {
    var settings by remember { mutableStateOf(reminder) }
    var picking by remember { mutableStateOf(false) }
    var leaving by remember { mutableStateOf(false) }
    fun save(next: ReminderSettings) {
        settings = next
        actions.saveReminder(next)
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Section("通知")
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("期限のお知らせ")
                Meta("毎朝、今日が期限のものと期限超過をまとめて知らせます。数分ずれることがあります。")
            }
            Switch(settings.enabled, { save(settings.copy(enabled = it)) }, Modifier.semantics { contentDescription = "期限のお知らせ" })
        }
        if (settings.enabled) TextButton({ picking = true }) { Text("時刻 %02d:%02d".format(settings.time.hour, settings.time.minute)) }
        Section("アカウント")
        Text(email)
        TextButton({ if (pending) leaving = true else actions.signOut() }) { Text("ログアウト") }
    }
    if (picking) {
        val picker = rememberTimePickerState(settings.time.hour, settings.time.minute, is24Hour = true)
        AlertDialog(
            { picking = false },
            confirmButton = {
                TextButton({
                    save(settings.copy(time = LocalTime.of(picker.hour, picker.minute)))
                    picking = false
                }) { Text("決定") }
            },
            dismissButton = { TextButton({ picking = false }) { Text("やめる") } },
            text = { TimePicker(picker) },
        )
    }
    if (leaving) {
        AlertDialog(
            { leaving = false },
            confirmButton = { TextButton({ actions.signOut() }) { Text("ログアウト") } },
            dismissButton = { TextButton({ leaving = false }) { Text("やめる") } },
            text = { Text("まだ送信していない変更があります。ログアウトすると失われます。") },
        )
    }
}

@Composable
private fun RowButton(icon: String, label: String, enabled: Boolean = true, onClick: () -> Unit) =
    TextButton(onClick, Modifier.width(40.dp).semantics { contentDescription = label }, enabled, contentPadding = PaddingValues(0.dp)) { Text(icon) }

@Composable
fun Section(text: String) =
    Text(text, Modifier.padding(top = 12.dp), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
fun Meta(text: String, warning: Boolean = false) =
    Text(text, style = MaterialTheme.typography.bodySmall, color = if (warning) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
private fun Hint(text: String) = Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
fun MessageScreen(text: String, error: String? = null, button: String? = null, onClick: () -> Unit = {}) {
    Surface(Modifier.fillMaxSize()) {
        Column(Modifier.padding(32.dp), Arrangement.spacedBy(16.dp, Alignment.CenterVertically), Alignment.CenterHorizontally) {
            Text(text)
            if (error != null) Text(error, color = MaterialTheme.colorScheme.error)
            if (button != null) Button(onClick) { Text(button) }
        }
    }
}
