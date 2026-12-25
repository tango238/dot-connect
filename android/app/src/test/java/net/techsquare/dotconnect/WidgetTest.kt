package net.techsquare.dotconnect

import androidx.glance.appwidget.testing.unit.runGlanceAppWidgetUnitTest
import androidx.glance.testing.unit.hasText
import androidx.test.core.app.ApplicationProvider
import net.techsquare.dotconnect.model.Item
import net.techsquare.dotconnect.model.newTodoData
import net.techsquare.dotconnect.widget.WidgetContent
import net.techsquare.dotconnect.widget.WidgetState
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = android.app.Application::class)
class WidgetTest {
    private fun shows(state: WidgetState, vararg texts: String) = runGlanceAppWidgetUnitTest {
        setContext(ApplicationProvider.getApplicationContext())
        provideComposable { WidgetContent(state) }
        for (text in texts) onNode(hasText(text)).assertExists()
    }

    @Test fun listsTodos() =
        shows(WidgetState.Today(listOf(Item("a", "todo", 1, newTodoData("牛乳を買う", "", 0)))), "今日やること", "＋", "牛乳を買う")

    @Test fun showsEmptyAndSignedOut() {
        shows(WidgetState.Today(emptyList()), "まだありません")
        shows(WidgetState.SignedOut, "アプリを開いてログインしてください")
    }
}
