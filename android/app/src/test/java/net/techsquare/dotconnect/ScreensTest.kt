package net.techsquare.dotconnect

import android.app.AlarmManager
import android.app.NotificationManager
import android.content.Context
import android.graphics.Bitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.flow.flowOf
import net.techsquare.dotconnect.data.Snapshot
import net.techsquare.dotconnect.model.*
import net.techsquare.dotconnect.notify.Reminder
import net.techsquare.dotconnect.notify.ReminderSettings
import net.techsquare.dotconnect.ui.DotConnectTheme
import net.techsquare.dotconnect.ui.HomeActions
import net.techsquare.dotconnect.ui.HomeScreen
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.time.LocalDate
import java.time.LocalTime

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], application = android.app.Application::class, qualifiers = "w393dp-h851dp-xxhdpi")
class ScreensTest {
    @get:Rule val compose = createComposeRule()

    private val day = LocalDate.of(2026, 12, 23)
    private val context get() = ApplicationProvider.getApplicationContext<Context>()
    private val writes = mutableListOf<Write>()
    private val added = mutableListOf<Triple<String, String, Boolean>>()
    private var draft: Draft? = null

    private fun todo(id: String, title: String, vararg changes: Pair<String, Any?>) =
        Item(id, "todo", 1, newTodoData(title, "", 0) + changes)

    private val snapshot = Snapshot(
        day,
        todos = listOf(
            todo("a", "検索APIにページネーション情報を含める", "dueDate" to "$day", "milestoneId" to "m", "urgency" to 5L),
            todo("b", "請求書を送る", "dueDate" to "2026-12-20"),
            todo("c", "READMEを直す"),
        ),
        rows = emptyList(),
        milestones = listOf(Item("m", "milestone", 1, mapOf("title" to "検索リニューアル", "status" to "active", "targetDate" to "2027-01-03", "description" to ""))),
        offline = true,
    )

    private fun show(draft: Draft? = null) = compose.setContent {
        DotConnectTheme {
            HomeScreen(snapshot, "me@example.com", draft, null, ReminderSettings(true, LocalTime.of(8, 0)), object : HomeActions {
                override fun write(writes: List<Write>) { this@ScreensTest.writes += writes }
                override fun add(title: String, description: String, today: Boolean) { added += Triple(title, description, today) }
                override fun openDraft(draft: Draft?) { this@ScreensTest.draft = draft }
                override fun messageShown() {}
                override fun related(todo: Item) = flowOf(listOf(Item("l", "comment", 1, mapOf("body" to "ログ1", "createdAt" to "2026-12-22 01:00:00"))))
                override fun saveReminder(settings: ReminderSettings) = Reminder.save(context, settings)
                override fun signOut() {}
            })
        }
    }

    /** SCREENSHOT_DIR を指定したときだけ、見た目の確認用に画像を残す。 */
    private fun screenshot(name: String) {
        val dir = System.getenv("SCREENSHOT_DIR") ?: return
        File(dir, "$name.png").outputStream().use {
            compose.onRoot().captureToImage().asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it)
        }
    }

    @Test fun completesFromTodayList() {
        show()
        compose.onNodeWithText("圏外").assertExists()
        compose.onNodeWithText("請求書を送る").assertDoesNotExist()
        screenshot("today")
        compose.onNodeWithContentDescription("検索APIにページネーション情報を含める を完了").performClick()
        assertEquals("a" to "done", writes.single().let { it.id to it.data["status"] })
    }

    @Test fun addsToTodayFromTodoList() {
        show()
        compose.onNodeWithText("TODO").performClick()
        compose.onNodeWithText("期限 2026-12-20(超過)").assertExists()
        screenshot("todos")
        compose.onNodeWithText("検索").performTextInput("readme")
        compose.onNodeWithText("請求書を送る").assertDoesNotExist()
        compose.onNodeWithText("今日へ").performClick()
        // 期日で載っている a を行にしてから、c を後ろに足す。
        assertEquals(listOf("a" to 0, "c" to 1), writes.map { it.data["todoId"] to it.data["position"] })
    }

    @Test fun editsTodo() {
        show()
        compose.onNodeWithText("検索APIにページネーション情報を含める").performClick()
        compose.onNodeWithText("説明").performTextInput("詳細")
        compose.onNodeWithText("保存").performClick()
        val saved = writes.single().data
        assertEquals(listOf("詳細", "m", 5), listOf(saved["description"], saved["milestoneId"], saved["urgency"]))
    }

    @Test fun sharedTextOpensFilledSheet() {
        show(Draft("記事の題", "https://example.com/", today = false))
        compose.onNodeWithText("追加").performClick()
        assertEquals(listOf(Triple("記事の題", "https://example.com/", false)), added)
        assertNull(draft)
    }

    @Test fun reminderCanBeTurnedOff() {
        val alarms = shadowOf(context.getSystemService(AlarmManager::class.java))
        Reminder.schedule(context)
        assertEquals(1, alarms.scheduledAlarms.size)
        show()
        compose.onNodeWithText("設定").performClick()
        compose.onNodeWithText("時刻 08:00").assertExists()
        screenshot("settings")
        compose.onNodeWithContentDescription("期限のお知らせ").performClick()
        assertEquals(false, Reminder.settings(context).enabled)
        assertEquals(0, alarms.scheduledAlarms.size)
    }

    @Test fun notificationListsTitlesAndClearsWhenEmpty() {
        val manager = shadowOf(context.getSystemService(NotificationManager::class.java))
        Reminder.show(context, dueSummary(snapshot.todos, day))
        val shown = manager.allNotifications.single()
        assertEquals("期限超過 1件・今日が期限 1件", shown.extras.getString("android.title"))
        assertEquals("期限超過 1件・今日が期限 1件", shown.publicVersion.extras.getString("android.title"))
        assertNull(shown.publicVersion.extras.getString("android.text"))
        Reminder.show(context, dueSummary(emptyList(), day))
        assertEquals(0, manager.size())
    }
}
