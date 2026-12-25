package net.techsquare.dotconnect.ui

import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.flow.Flow
import net.techsquare.dotconnect.R
import net.techsquare.dotconnect.data.Snapshot
import net.techsquare.dotconnect.model.Draft
import net.techsquare.dotconnect.model.Item
import net.techsquare.dotconnect.model.Write
import net.techsquare.dotconnect.model.addToTodayWrites
import net.techsquare.dotconnect.model.deviceCode
import net.techsquare.dotconnect.model.filterTodos
import net.techsquare.dotconnect.model.isTrusted
import net.techsquare.dotconnect.model.moved
import net.techsquare.dotconnect.model.removeFromTodayWrite
import net.techsquare.dotconnect.model.reorderWrites
import net.techsquare.dotconnect.model.sortTodos
import net.techsquare.dotconnect.model.todayTodos
import net.techsquare.dotconnect.model.toggleDone
import net.techsquare.dotconnect.notify.ReminderSettings

interface HomeActions {
    fun write(writes: List<Write>)
    fun add(title: String, description: String, today: Boolean)
    fun openDraft(draft: Draft?)
    fun messageShown()
    fun related(todo: Item): Flow<List<Item>>
    fun saveReminder(settings: ReminderSettings)
    fun saveAppearance(appearance: Appearance)
    /** この端末の鍵を作り、Rex へ投入できる端末として登録する。 */
    fun registerDevice()
    fun dispatch(todo: Item)
    fun signOut()
}

enum class Tab(val label: String, val title: String, @param:DrawableRes val icon: Int) {
    Today("今日", "今日やること", R.drawable.ic_tab_today),
    Todos("TODO", "TODO", R.drawable.ic_tab_todos),
    Milestones("目標", "マイルストーン", R.drawable.ic_tab_milestones),
    Settings("設定", "設定", R.drawable.ic_tab_settings),
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    data: Snapshot,
    email: String,
    draft: Draft?,
    message: String?,
    reminder: ReminderSettings,
    appearance: Appearance,
    /** Rex への投入用に登録済みなら、この端末の ID。 */
    deviceId: String?,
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

    val p = LocalPalette.current
    Scaffold(
        topBar = { Header(tab, data) },
        bottomBar = {
            Column {
                HorizontalDivider(color = p.border)
                NavigationBar(containerColor = p.bgRaise) {
                    for (item in Tab.entries) {
                        val count = when (item) {
                            Tab.Todos -> data.todos.count { !it.done }
                            Tab.Milestones -> data.milestones.count { it.string("status") == "active" }
                            else -> 0
                        }
                        NavigationBarItem(
                            tab == item, { tab = item },
                            icon = {
                                Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Icon(painterResource(item.icon), null, Modifier.size(20.dp))
                                    if (count > 0) Text("$count", fontSize = 11.sp, lineHeight = 11.sp, fontFamily = FontFamily.Monospace)
                                }
                            },
                            label = { Text(item.label) },
                            colors = NavigationBarItemDefaults.colors(
                                selectedIconColor = p.accent, selectedTextColor = p.accent, indicatorColor = p.accentDim,
                                unselectedIconColor = p.textDim, unselectedTextColor = p.textDim,
                            ),
                        )
                    }
                }
            }
        },
        floatingActionButton = {
            if (tab == Tab.Today || tab == Tab.Todos) {
                FloatingActionButton({ actions.openDraft(Draft("", "", today = tab == Tab.Today)) }, containerColor = p.accent, contentColor = p.onAccent) {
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
                    Tab.Settings -> item { Settings(email, reminder, appearance, deviceId, isTrusted(data.devices, deviceId), data.pending, actions) }
                }
            }
        }
    }

    if (draft != null) AddSheet(draft, actions)
    // 開いている間に他の端末で消されたら閉じる。
    data.todos.find { it.id == editingId }?.let { todo -> EditSheet(todo, data.milestones, isTrusted(data.devices, deviceId), actions) { editingId = null } }
}

private fun LazyListScope.today(data: Snapshot, actions: HomeActions, onOpen: (String) -> Unit) {
    val todos = todayTodos(data.todos, data.rows, data.day)
    val ids = todos.map { it.id }
    fun move(id: String, delta: Int) =
        actions.write(reorderWrites(data.rows, data.day, moved(ids, id, delta), System.currentTimeMillis()))
    item { Section("残り ${todos.count { !it.done }}件") }
    if (todos.isEmpty()) item { Hint("まだありません。「＋」で追加するか、TODO の「今日へ」で足します。") }
    // デスクトップ版と同じく、1つの枠の中に線で区切って並べる。
    if (todos.isNotEmpty()) item {
        Column(Modifier.fillMaxWidth().border(1.dp, LocalPalette.current.border, RoundedCornerShape(8.dp))) {
            todos.forEachIndexed { index, todo ->
                if (index > 0) HorizontalDivider(color = LocalPalette.current.border)
                TodoRow(todo, data, actions, onOpen, leading = {
                    Column {
                        RowButton("↑", "上へ", index > 0) { move(todo.id, -1) }
                        RowButton("↓", "下へ", index < todos.lastIndex) { move(todo.id, 1) }
                    }
                }) {
                    RowButton("✕", "今日から外す") { actions.write(listOf(removeFromTodayWrite(data.rows, data.day, todo.id, System.currentTimeMillis()))) }
                }
            }
        }
    }
}

private fun LazyListScope.todos(data: Snapshot, query: String, actions: HomeActions, onOpen: (String) -> Unit) {
    val listed = todayTodos(data.todos, data.rows, data.day).map { it.id }.toSet()
    val (done, open) = filterTodos(data.todos, query).partition { it.done }
    if (open.isEmpty()) item { Hint("未完了の TODO はありません。") }
    items(sortTodos(open), key = { it.id }) { todo ->
        TodoRow(todo, data, actions, onOpen, Modifier.panel()) {
            if (todo.id !in listed) {
                Btn({ actions.write(addToTodayWrites(data.todos, data.rows, data.day, todo.id, System.currentTimeMillis())) }, Modifier.padding(end = 10.dp)) { Text("今日へ") }
            }
        }
    }
    if (done.isNotEmpty()) {
        item { Section("最近7日の完了") }
        items(done.sortedByDescending { it.string("completedAt") }, key = { it.id }) { TodoRow(it, data, actions, onOpen, Modifier.panel()) {} }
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
            val due = milestone.stringOrNull("targetDate")
            val late = status == "active" && due != null && due < data.day.toString()
            Column(Modifier.panel().alpha(if (status == "active") 1f else .6f).padding(16.dp), Arrangement.spacedBy(6.dp)) {
                Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                    Box(Modifier.size(10.dp).background(milestoneColor(milestone), RoundedCornerShape(3.dp)))
                    Text(milestone.title, Modifier.weight(1f), fontSize = 15.sp, fontWeight = FontWeight.Bold)
                    if (due != null) Meta("〜$due", late, mono = true)
                }
                if (milestone.description.isNotEmpty()) Meta(milestone.description)
                Meta("未完了 ${open}件", mono = true)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TodoRow(
    todo: Item, data: Snapshot, actions: HomeActions, onOpen: (String) -> Unit,
    modifier: Modifier = Modifier, leading: @Composable () -> Unit = {}, buttons: @Composable () -> Unit,
) {
    val p = LocalPalette.current
    Row(modifier.fillMaxWidth().alpha(if (todo.done) .62f else 1f), verticalAlignment = Alignment.CenterVertically) {
        leading()
        RoundCheck(todo.done, "${todo.title} を完了") { actions.write(listOf(toggleDone(todo, System.currentTimeMillis()))) }
        Column(Modifier.weight(1f).clickable { onOpen(todo.id) }.padding(top = 12.dp, bottom = 12.dp, end = 10.dp), Arrangement.spacedBy(6.dp)) {
            Text(
                todo.title, color = p.text, fontSize = 15.sp, lineHeight = 21.sp, fontWeight = FontWeight.SemiBold,
                textDecoration = if (todo.done) TextDecoration.LineThrough else null,
            )
            val milestone = data.milestones.find { it.id == todo.milestoneId }
            if (milestone != null || todo.dueDate != null || todo.urgency > 1 || todo.importance > 1) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    PriorityBadge(todo)
                    milestone?.let { MilestoneChip(it) }
                    DueBadge(todo, data.day)
                }
            }
        }
        buttons()
    }
}

/** ロゴの点・見出し・日付と、同期の状態。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Header(tab: Tab, data: Snapshot) {
    val p = LocalPalette.current
    val status = when {
        data.pending && data.offline -> "圏外(未送信あり)"
        data.pending -> "送信中…"
        data.offline -> "圏外"
        else -> ""
    }
    TopAppBar(
        title = {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(10.dp).background(p.accent, CircleShape))
                Text(tab.title, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                if (tab == Tab.Today) Meta(data.day.format(HEADER_DATE), mono = true)
            }
        },
        actions = { Text(status, Modifier.padding(end = 16.dp), color = p.textDim, fontSize = 12.sp) },
        colors = TopAppBarDefaults.topAppBarColors(containerColor = p.bg, scrolledContainerColor = p.bg),
    )
}

private val HEADER_DATE = DateTimeFormatter.ofPattern("M月d日(E)", Locale.JAPANESE)

/** .todo / .ms-card の枠。 */
@Composable
private fun Modifier.panel(): Modifier {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(8.dp)
    return fillMaxWidth().clip(shape).background(p.bgRaise).border(1.dp, p.border, shape)
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun Settings(
    email: String, reminder: ReminderSettings, appearance: Appearance, deviceId: String?, trusted: Boolean, pending: Boolean, actions: HomeActions,
) {
    var settings by remember { mutableStateOf(reminder) }
    var picking by remember { mutableStateOf(false) }
    var leaving by remember { mutableStateOf(false) }
    fun save(next: ReminderSettings) {
        settings = next
        actions.saveReminder(next)
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Section("外観")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for (choice in Appearance.entries) Chip(choice.label, choice == appearance) { actions.saveAppearance(choice) }
        }
        Section("通知")
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("期限のお知らせ")
                Meta("毎朝、今日が期限のものと期限超過をまとめて知らせます。数分ずれることがあります。")
            }
            Switch(settings.enabled, { save(settings.copy(enabled = it)) }, Modifier.semantics { contentDescription = "期限のお知らせ" })
        }
        if (settings.enabled) Btn({ picking = true }) { Text("時刻 %02d:%02d".format(settings.time.hour, settings.time.minute)) }
        Section("Rex への投入")
        if (deviceId == null) {
            Meta("登録して Mac で承認すると、この端末から TODO を Rex へ投入できます。投入のたびの Mac での確認はありません。")
            Btn({ actions.registerDevice() }) { Text("この端末を登録") }
        } else {
            Text("確認コード ${deviceCode(deviceId)}", fontFamily = FontFamily.Monospace)
            Meta(
                if (trusted) "Mac で承認済みです。TODO を開くと「Rex に投入」が使えます。"
                else "Mac の設定の「スマホ同期」に、この確認コードの端末が出ます。同じコードであることを確かめて「信頼する」を押してください。",
            )
        }
        Section("アカウント")
        Text(email)
        Btn({ if (pending) leaving = true else actions.signOut() }) { Text("ログアウト") }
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
private fun RowButton(icon: String, label: String, enabled: Boolean = true, onClick: () -> Unit) {
    val p = LocalPalette.current
    Box(
        Modifier.size(36.dp, 32.dp).semantics { contentDescription = label }.clickable(enabled, role = Role.Button, onClick = onClick),
        Alignment.Center,
    ) { Text(icon, color = if (enabled) p.text else p.textFaint.copy(alpha = .5f), fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
}

@Composable
fun Section(text: String) =
    Text(text, Modifier.padding(top = 8.dp), color = LocalPalette.current.textFaint, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, letterSpacing = .5.sp)

@Composable
fun Meta(text: String, warning: Boolean = false, mono: Boolean = false) = Text(
    text, color = if (warning) LocalPalette.current.blocked else LocalPalette.current.textDim, fontSize = 12.sp, lineHeight = 18.sp,
    fontFamily = if (mono) FontFamily.Monospace else null,
)

@Composable
private fun Hint(text: String) = Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant)

@Composable
fun MessageScreen(text: String, error: String? = null, button: String? = null, onClick: () -> Unit = {}) {
    Surface(Modifier.fillMaxSize()) {
        Column(Modifier.padding(32.dp), Arrangement.spacedBy(16.dp, Alignment.CenterVertically), Alignment.CenterHorizontally) {
            Text(text)
            if (error != null) Text(error, color = MaterialTheme.colorScheme.error)
            if (button != null) Btn(onClick, accent = true) { Text(button) }
        }
    }
}
