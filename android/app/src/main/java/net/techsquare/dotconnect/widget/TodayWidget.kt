package net.techsquare.dotconnect.widget

import android.content.Context
import android.content.Intent
import android.os.SystemClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.CheckBox
import androidx.glance.appwidget.CheckboxDefaults
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.lazy.items
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.updateAll
import androidx.glance.background
import androidx.glance.color.ColorProvider
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.padding
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextDecoration
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import androidx.glance.unit.ColorProvider as FixedColor
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeoutOrNull
import net.techsquare.dotconnect.MainActivity
import net.techsquare.dotconnect.data.Store
import net.techsquare.dotconnect.firebaseReady
import net.techsquare.dotconnect.model.Item
import net.techsquare.dotconnect.model.todayTodos
import net.techsquare.dotconnect.model.toggleDone
import net.techsquare.dotconnect.ui.Appearance
import net.techsquare.dotconnect.ui.DarkPalette
import net.techsquare.dotconnect.ui.LightPalette
import net.techsquare.dotconnect.ui.Palette
import java.time.LocalDate

sealed interface WidgetState {
    data object SignedOut : WidgetState
    data class Today(val todos: List<Item>) : WidgetState
}

class TodayWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) = coroutineScope {
        // まず控えで描き、サーバーの分は届いたら差し替える。
        refresh(context, fresh = false)
        launch { if (serverDataIsOld()) refresh(context, fresh = true) }
        provideContent {
            val current by state.collectAsState()
            val chosen by appearance.collectAsState()
            WidgetContent(current, chosen)
        }
    }

    companion object {
        // 描画中のウィジェットは updateAll では読み直さず再描画だけするので、中身は
        // ここに置いて購読する。
        private val state = MutableStateFlow<WidgetState>(WidgetState.SignedOut)
        private val appearance = MutableStateFlow(Appearance.System)
        private const val SERVER_INTERVAL_MS = 10 * 60_000L
        private var loadedFromServerAt: Long? = null

        // アプリの操作のたびにも描き直されるので、サーバーへは間を空けて聞く。
        private fun serverDataIsOld() =
            loadedFromServerAt?.let { SystemClock.elapsedRealtime() - it > SERVER_INTERVAL_MS } ?: true

        private suspend fun refresh(context: Context, fresh: Boolean) {
            appearance.value = Appearance.load(context)
            val store = if (firebaseReady(context)) Store.current() else null
            if (store == null) {
                state.value = WidgetState.SignedOut
                return
            }
            if (fresh) loadedFromServerAt = SystemClock.elapsedRealtime()
            val today = LocalDate.now()
            val snapshot = store.load(today, fresh)
            state.value = WidgetState.Today(todayTodos(snapshot.todos, snapshot.rows, today))
        }

        /** アプリやウィジェットで何か変わったとき、控えから描き直す。 */
        suspend fun redraw(context: Context) {
            refresh(context, fresh = false)
            TodayWidget().updateAll(context)
        }

        /** 置かれているウィジェットの中身から1件探して、完了を切り替える。 */
        internal suspend fun toggle(context: Context, todoId: String) {
            val store = (if (firebaseReady(context)) Store.current() else null) ?: return
            val todo = store.load(LocalDate.now(), fresh = false).todos.find { it.id == todoId } ?: return
            val sent = store.write(listOf(toggleDone(todo, System.currentTimeMillis())))
            redraw(context)
            // 送り終わる前にプロセスが止められないよう少し待つ。圏外なら控えに
            // 残り、次に動いたときに送られる。
            withTimeoutOrNull(8_000) { runCatching { sent.await() } }
        }
    }
}

class TodayWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget = TodayWidget()
}

private val todoIdKey = ActionParameters.Key<String>("todoId")

class ToggleAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        TodayWidget.toggle(context, parameters[todoIdKey] ?: return)
    }
}

/** 「端末に合わせる」はホーム画面の側で切り替わり、選んであればその色に固定する。 */
private fun color(appearance: Appearance, pick: (Palette) -> Color): ColorProvider = when (appearance) {
    Appearance.System -> ColorProvider(day = pick(LightPalette), night = pick(DarkPalette))
    Appearance.Light -> FixedColor(pick(LightPalette))
    Appearance.Dark -> FixedColor(pick(DarkPalette))
}

@Composable
fun WidgetContent(state: WidgetState, appearance: Appearance = Appearance.System) {
    val context = LocalContext.current
    val open = actionStartActivity(Intent(context, MainActivity::class.java))
    val add = actionStartActivity(Intent(context, MainActivity::class.java).setAction(MainActivity.ACTION_ADD))
    val accent = color(appearance) { it.accent }
    val dim = TextStyle(color = color(appearance) { it.textDim }, fontSize = 13.sp)
    val title = TextStyle(color = color(appearance) { it.text }, fontSize = 14.sp, fontWeight = FontWeight.Medium)
    Column(GlanceModifier.fillMaxSize().background(color(appearance) { it.bgRaise }).cornerRadius(16.dp).padding(8.dp)) {
        Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("●", GlanceModifier.padding(start = 8.dp), TextStyle(color = accent, fontSize = 10.sp))
            Text("今日やること", GlanceModifier.defaultWeight().padding(8.dp).clickable(open), title.copy(fontSize = 15.sp, fontWeight = FontWeight.Bold))
            if (state is WidgetState.Today) {
                Text("＋", GlanceModifier.padding(horizontal = 16.dp, vertical = 8.dp).clickable(add), TextStyle(color = accent, fontSize = 20.sp))
            }
        }
        when {
            state !is WidgetState.Today -> Text("アプリを開いてログインしてください", GlanceModifier.padding(8.dp).clickable(open), dim)
            state.todos.isEmpty() -> Text("まだありません", GlanceModifier.padding(8.dp).clickable(open), dim)
            else -> LazyColumn(GlanceModifier.fillMaxSize()) {
                items(state.todos) { todo ->
                    CheckBox(
                        checked = todo.done,
                        onCheckedChange = actionRunCallback<ToggleAction>(actionParametersOf(todoIdKey to todo.id)),
                        modifier = GlanceModifier.fillMaxWidth().padding(vertical = 6.dp),
                        text = todo.title,
                        style = if (todo.done) title.copy(color = color(appearance) { it.textFaint }, textDecoration = TextDecoration.LineThrough) else title,
                        colors = if (todo.done) CheckboxDefaults.colors(color(appearance) { it.done }, color(appearance) { it.done })
                        else CheckboxDefaults.colors(color(appearance) { it.textFaint }, color(appearance) { it.textFaint }),
                        maxLines = 2,
                    )
                }
            }
        }
    }
}
