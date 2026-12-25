package net.techsquare.dotconnect

import net.techsquare.dotconnect.model.*
import net.techsquare.dotconnect.notify.Reminder
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import net.techsquare.dotconnect.data.DeviceKey
import java.io.File
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.PublicKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZonedDateTime

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = android.app.Application::class)
class RecordsTest {
    private val day = LocalDate.of(2026, 12, 23)
    private val now = 1_798_000_000_000L

    private fun todo(id: String, vararg changes: Pair<String, Any?>) =
        Item(id, "todo", 1, newTodoData(id, "", now) + changes)

    private fun row(todoId: String, position: Int, removed: Boolean = false) = Item(
        dayRecordId(day, todoId), "day", 1,
        mapOf("day" to "$day", "todoId" to todoId, "position" to position, "source" to "manual", "removed" to removed),
    )

    private fun applied(rows: List<Item>, writes: List<Write>) =
        (rows + writes.map { Item(it.id, it.kind, it.editedAt, it.data) }).associateBy { it.id }.values.toList()

    private fun listed(todos: List<Item>, rows: List<Item>) = todayTodos(todos, rows, day).map { it.id }

    /** Web 画面・Mac と同じ見本(tests/mobile/fixtures.test.ts も読む)。 */
    @Test fun matchesSharedFixture() {
        val fixture = JSONObject(File("../../tests/fixtures/phone-records.json").readText())
        fun JSONObject.toMap() = keys().asSequence().associateWith { key -> get(key).takeUnless { it == JSONObject.NULL } }
        val expected = fixture.getJSONObject("todo").toMap()
        val at = fixture.getLong("now")
        val data = newTodoData(expected["title"] as String, expected["description"] as String, at)
        assertEquals(expected, data)
        val write = addToTodayWrites(listOf(Item("t1", "todo", 1, data)), emptyList(), LocalDate.parse(fixture.getString("day")), "t1", at).single()
        assertEquals(fixture.getJSONObject("dayRow").getString("id"), write.id)
        assertEquals(fixture.getJSONObject("dayRow").getJSONObject("data").toMap(), write.data)
    }

    @Test fun dueTodayIsListedAndAddedGoesLast() {
        val todos = listOf(todo("new"), todo("due", "dueDate" to "$day"))
        assertEquals(listOf("due"), listed(todos, emptyList()))
        assertEquals(listOf("due", "new"), listed(todos, applied(emptyList(), addToTodayWrites(todos, emptyList(), day, "new", now))))
    }

    @Test fun removedStaysRemovedUntilAddedAgain() {
        val todos = listOf(todo("a", "dueDate" to "$day"), todo("b"))
        val removed = listOf(row("a", 0), row("b", 1)).let { applied(it, listOf(removeFromTodayWrite(it, day, "a", now))) }
        assertEquals(listOf("b"), listed(todos, removed))
        assertEquals(listOf("b", "a"), listed(todos, applied(removed, addToTodayWrites(todos, removed, day, "a", now))))
    }

    @Test fun reorderWritesOnlyMovedRows() {
        val todos = listOf("a", "b", "c").map { todo(it) }
        val rows = listOf(row("a", 0), row("b", 1), row("c", 2))
        val writes = reorderWrites(rows, day, moved(listOf("a", "b", "c"), "b", -1), now)
        assertEquals(2, writes.size)
        assertEquals(listOf("b", "a", "c"), listed(todos, applied(rows, writes)))
        assertEquals(listOf("a", "b"), moved(listOf("a", "b"), "a", -1))
    }

    @Test fun editIsAlwaysNewerAndKeepsUnknownFields() {
        val previous = Item("a", "todo", now + 5000, mapOf("title" to "old", "future" to 1L))
        val write = buildWrite("a", "todo", previous, mapOf("title" to "new"), now)
        assertEquals(now + 5001, write.editedAt)
        assertEquals(mapOf("title" to "new", "future" to 1L), write.data)
    }

    @Test fun toggleDoneRoundTrip() {
        val done = toggleDone(todo("a", "milestoneId" to "m"), now)
        assertEquals("done", done.data["status"])
        assertEquals(sqlTimestamp(now), done.data["completedAt"])
        assertEquals("m", done.data["completedMilestoneId"])
        val reopened = toggleDone(Item("a", "todo", 1, done.data), now)
        assertEquals("open", reopened.data["status"])
        assertEquals(null, reopened.data["completedAt"])
    }

    @Test fun sortsByDueDateThenPriority() {
        val todos = listOf(todo("none"), todo("high", "urgency" to 5L), todo("later", "dueDate" to "2026-12-30"), todo("soon", "dueDate" to "2026-12-24"))
        assertEquals(listOf("soon", "later", "high", "none"), sortTodos(todos).map { it.id })
    }

    @Test fun dueBadgeMatchesDesktop() {
        fun badge(due: String?, status: String = "open") = dueBadge(todo("a", "dueDate" to due, "status" to status), day)
        assertEquals("12/20 (3日超過)" to DueLevel.Overdue, badge("2026-12-20"))
        assertEquals("今日" to DueLevel.Soon, badge("$day"))
        assertEquals("明日" to DueLevel.Soon, badge("2026-12-24"))
        assertEquals("1/3" to DueLevel.Normal, badge("2027-01-03"))
        assertEquals("12/20" to DueLevel.Normal, badge("2026-12-20", "done"))
        assertEquals(null, badge(null))
    }

    /** Mac と同じ見本(tests/cloud/remoteDispatch.test.ts も読む)。 */
    @Test fun dispatchRequestMatchesSharedFixture() {
        val fixture = JSONObject(File("../../tests/fixtures/dispatch-signature.json").readText())
        val publicKey = Base64.getDecoder().decode(fixture.getString("publicKey"))
        val deviceId = fixture.getString("deviceId")
        val message = dispatchMessage(deviceId, fixture.getString("requestId"), fixture.getString("todoId"), fixture.getLong("requestedAt"))
        assertEquals(fixture.getString("message"), message)
        assertEquals(deviceId, fingerprint(publicKey))
        assertEquals(fixture.getString("code"), deviceCode(deviceId))
        fun verifies(key: PublicKey, text: String, signature: String) = Signature.getInstance("SHA256withECDSA").run {
            initVerify(key)
            update(text.toByteArray())
            verify(Base64.getDecoder().decode(signature))
        }
        // Mac(node:crypto)の署名を、この端末と同じ方式で検証できる。
        assertTrue(verifies(KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(publicKey)), message, fixture.getString("signature")))

        val pair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        val key = DeviceKey(pair.public.encoded, pair.private)
        val device = deviceWrite(key.publicKey, "Pixel", now)
        assertEquals("device-${fingerprint(key.publicKey)}", device.id)
        assertEquals(false, device.data["trusted"])
        val request = dispatchWrite("dispatch-abc12345", "t1", fingerprint(key.publicKey), now, key::sign)
        assertEquals(listOf("dispatch", "requested", now), listOf(request.kind, request.data["state"], request.data["requestedAt"]))
        assertTrue(verifies(pair.public, dispatchMessage(fingerprint(key.publicKey), "dispatch-abc12345", "t1", now), request.data["signature"] as String))
    }

    @Test fun dispatchStatusFollowsLatestRequest() {
        fun request(at: Long, state: String, message: String? = null) =
            Item("d$at", "dispatch", 1, mapOf("state" to state, "message" to message, "requestedAt" to at))
        assertEquals(null, dispatchStatus(listOf(todo("a")), now))
        assertEquals(true, dispatchStatus(listOf(request(now - 1000, "requested")), now)!!.waiting)
        assertEquals(true, dispatchStatus(listOf(request(now - DISPATCH_TTL_MS - 1, "requested")), now)!!.failed)
        val latest = dispatchStatus(listOf(request(now - 5000, "failed", "x"), request(now - 1000, "done")), now)!!
        assertEquals(DispatchStatus("Rex に投入しました"), latest)
        assertEquals("投入できませんでした: x", dispatchStatus(listOf(request(now, "failed", "x")), now)!!.text)
        val device = Item("device-abc", "device", 1, mapOf("trusted" to true))
        assertEquals(listOf(true, false, false), listOf(isTrusted(listOf(device), "abc"), isTrusted(listOf(device), "other"), isTrusted(listOf(device), null)))
    }

    @Test fun shareBecomesDraft() {
        assertEquals(Draft("記事の題", "https://example.com/a", false), draftFromShare("記事の題", "https://example.com/a"))
        assertEquals(Draft("https://example.com/a", "", false), draftFromShare(null, " https://example.com/a "))
        assertEquals(Draft("1行目", "1行目\n2行目", false), draftFromShare(null, "1行目\n2行目"))
        assertEquals(TITLE_MAX_LENGTH, draftFromShare(null, "あ".repeat(500)).title.length)
        assertEquals(Draft("", "", false), draftFromShare(null, null))
    }

    @Test fun summarizesDueTodos() {
        val summary = dueSummary(
            listOf(
                todo("late", "dueDate" to "2026-12-20"), todo("today", "dueDate" to "$day"), todo("future", "dueDate" to "2026-12-24"),
                todo("done", "dueDate" to "$day", "status" to "done"), todo("none"),
            ),
            day,
        )
        assertEquals(listOf("late"), summary.overdue.map { it.id })
        assertEquals(listOf("today"), summary.today.map { it.id })
        assertEquals("期限超過 1件・今日が期限 1件", summary.headline)
        assertTrue(dueSummary(listOf(todo("none")), day).isEmpty)
    }

    @Test fun nextReminderIsTodayOrTomorrow() {
        val eight = LocalTime.of(8, 0)
        val at = ZonedDateTime.parse("2026-12-23T07:59:00+09:00[Asia/Tokyo]")
        assertEquals(ZonedDateTime.parse("2026-12-23T08:00:00+09:00[Asia/Tokyo]"), Reminder.next(at, eight))
        assertEquals(ZonedDateTime.parse("2026-12-24T08:00:00+09:00[Asia/Tokyo]"), Reminder.next(at.plusMinutes(1), eight))
    }
}
