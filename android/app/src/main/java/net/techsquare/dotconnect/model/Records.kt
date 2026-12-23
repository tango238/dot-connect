package net.techsquare.dotconnect.model

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit

// 「何を表示するか」「何を書き込むか」を決める純粋な処理。Firestore も画面も
// 触らない。規則は Web 画面の mobile/src/lib/model.js と、レコードの形は Mac の
// src/cloud/records.ts とそろえる(tests/fixtures/ を両側のテストが読む)。

const val TITLE_MAX_LENGTH = 200
const val DESCRIPTION_MAX_LENGTH = 4000

/** data をそのまま持つのは、書き戻すときに知らない項目を落とさないため。 */
data class Item(val id: String, val kind: String, val editedAt: Long, val data: Map<String, Any?>) {
    fun string(key: String): String = data[key] as? String ?: ""
    fun stringOrNull(key: String): String? = data[key] as? String
    fun int(key: String, default: Int = 0): Int = (data[key] as? Number)?.toInt() ?: default

    val title get() = string("title")
    val description get() = string("description")
    val milestoneId get() = stringOrNull("milestoneId")
    val dueDate get() = stringOrNull("dueDate")
    val urgency get() = int("urgency", 1)
    val importance get() = int("importance", 1)
    val done get() = string("status") == "done"

    val todoId get() = string("todoId")
    val position get() = int("position")
    val removed get() = data["removed"] == true
    val manual get() = string("source") == "manual"
}

/** 書き込む1件。syncedAt は送るときにサーバーの時刻を入れる。 */
data class Write(val id: String, val kind: String, val editedAt: Long, val data: Map<String, Any?>)

private val SQL_TIMESTAMP = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss").withZone(ZoneOffset.UTC)

/** Mac の SQLite と同じ "YYYY-MM-DD HH:MM:SS"(UTC)。 */
fun sqlTimestamp(ms: Long): String = SQL_TIMESTAMP.format(Instant.ofEpochMilli(ms))

fun dayRecordId(day: LocalDate, todoId: String) = "day-$day-$todoId"

fun buildWrite(id: String, kind: String, previous: Item?, changes: Map<String, Any?>, now: Long) = Write(
    id = id,
    kind = kind,
    // 時計が遅れた端末でも、いま見ている版よりは必ず新しくする。
    editedAt = maxOf(now, (previous?.editedAt ?: 0) + 1),
    data = previous?.data.orEmpty() + changes,
)

fun newTodoData(title: String, description: String, now: Long): Map<String, Any?> = mapOf(
    "title" to title,
    "description" to description,
    "milestoneId" to null,
    "status" to "open",
    "urgency" to 1,
    "importance" to 1,
    "dueDate" to null,
    "scheduledStart" to null,
    "scheduledEnd" to null,
    "completedAt" to null,
    "completedMilestoneId" to null,
    "createdAt" to sqlTimestamp(now),
)

fun toggleDone(todo: Item, now: Long): Write {
    val changes = if (todo.done) {
        mapOf("status" to "open", "completedAt" to null, "completedMilestoneId" to null)
    } else {
        mapOf("status" to "done", "completedAt" to sqlTimestamp(now), "completedMilestoneId" to todo.milestoneId)
    }
    return buildWrite(todo.id, "todo", todo, changes, now)
}

// 合計点が高い順、同点なら緊急度が高い順(Mac の services/priority.ts と同じ)。
private val byPriority = compareByDescending<Item> { it.urgency + it.importance }.thenByDescending { it.urgency }

/** 期限が近い順、期限なしは後ろで優先順位順。 */
fun sortTodos(todos: List<Item>): List<Item> =
    todos.sortedWith(compareBy<Item> { it.dueDate ?: "9999" }.then(byPriority).thenBy { it.string("createdAt") })

fun filterTodos(todos: List<Item>, query: String): List<Item> {
    val q = query.trim()
    return if (q.isEmpty()) todos else todos.filter { it.title.contains(q, true) || it.description.contains(q, true) }
}

/** その日のリスト。手で足したものと、期日がその日のもの(外したものは除く)。 */
fun todayTodos(todos: List<Item>, rows: List<Item>, day: LocalDate): List<Item> {
    val byId = todos.associateBy { it.id }
    val today = day.toString()
    val listed = rows.sortedWith(compareBy<Item> { it.position }.thenBy { it.id })
        .filter { !it.removed }
        .mapNotNull { row -> byId[row.todoId]?.takeIf { row.manual || it.dueDate == today } }
    val known = rows.map { it.todoId }.toSet()
    return listed + todos.filter { it.dueDate == today && it.id !in known }.sortedWith(byPriority)
}

/** リストを ids の並びにする書き込み。期日で載っているだけの TODO も行にする。 */
fun reorderWrites(rows: List<Item>, day: LocalDate, ids: List<String>, now: Long): List<Write> {
    val byTodo = rows.associateBy { it.todoId }
    return ids.mapIndexedNotNull { position, todoId ->
        val row = byTodo[todoId]
        if (row != null && row.position == position && !row.removed) return@mapIndexedNotNull null
        dayWrite(row, day, todoId, position, if (row?.manual == true) "manual" else "due", removed = false, now)
    }
}

/** 末尾に足す。先に今の並びを行にするのは、順番を保つため。 */
fun addToTodayWrites(todos: List<Item>, rows: List<Item>, day: LocalDate, todoId: String, now: Long): List<Write> {
    val listed = todayTodos(todos, rows, day).map { it.id }
    if (todoId in listed) return emptyList()
    val position = maxOf(listed.size - 1, rows.maxOfOrNull { it.position } ?: -1) + 1
    val row = rows.find { it.todoId == todoId }
    return reorderWrites(rows, day, listed, now) + dayWrite(row, day, todoId, position, "manual", removed = false, now)
}

fun removeFromTodayWrite(rows: List<Item>, day: LocalDate, todoId: String, now: Long): Write {
    val row = rows.find { it.todoId == todoId }
    val source = if (row?.manual == true) "manual" else "due"
    return dayWrite(row, day, todoId, row?.position ?: rows.size, source, removed = true, now)
}

private fun dayWrite(row: Item?, day: LocalDate, todoId: String, position: Int, source: String, removed: Boolean, now: Long) =
    buildWrite(
        dayRecordId(day, todoId), "day", row,
        mapOf("day" to day.toString(), "todoId" to todoId, "position" to position, "source" to source, "removed" to removed),
        now,
    )

fun moved(ids: List<String>, id: String, delta: Int): List<String> {
    val from = ids.indexOf(id)
    val to = from + delta
    if (from == -1 || to !in ids.indices) return ids
    return ids.toMutableList().apply { add(to, removeAt(from)) }
}

data class Draft(val title: String, val description: String, val today: Boolean)

/** 他のアプリの「共有」から来た文章 → 追加画面の下書き。 */
fun draftFromShare(subject: String?, text: String?): Draft {
    val body = text.orEmpty().trim()
    val title = (subject.orEmpty().trim().ifEmpty { body.lineSequence().first().trim() }).take(TITLE_MAX_LENGTH)
    return Draft(title, if (body == title) "" else body.take(DESCRIPTION_MAX_LENGTH), today = false)
}

data class DueSummary(val overdue: List<Item>, val today: List<Item>) {
    val isEmpty get() = overdue.isEmpty() && today.isEmpty()
    val headline get() = listOfNotNull(
        "期限超過 ${overdue.size}件".takeIf { overdue.isNotEmpty() },
        "今日が期限 ${today.size}件".takeIf { today.isNotEmpty() },
    ).joinToString("・")
}

fun dueSummary(todos: List<Item>, day: LocalDate): DueSummary {
    val open = sortTodos(todos.filter { !it.done && it.dueDate != null })
    val today = day.toString()
    return DueSummary(open.filter { it.dueDate!! < today }, open.filter { it.dueDate == today })
}

enum class DueLevel { Overdue, Soon, Normal }

/** 期日のバッジ。文言はデスクトップ版の public/js/lib/dueBadge.js と同じ。 */
fun dueBadge(todo: Item, day: LocalDate): Pair<String, DueLevel>? {
    val due = todo.dueDate?.let { runCatching { LocalDate.parse(it) }.getOrNull() } ?: return null
    val monthDay = "${due.monthValue}/${due.dayOfMonth}"
    if (todo.done) return monthDay to DueLevel.Normal
    val days = ChronoUnit.DAYS.between(day, due)
    return when {
        days < 0 -> "$monthDay (${-days}日超過)" to DueLevel.Overdue
        days == 0L -> "今日" to DueLevel.Soon
        days == 1L -> "明日" to DueLevel.Soon
        else -> monthDay to DueLevel.Normal
    }
}
