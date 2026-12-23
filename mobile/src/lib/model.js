// 画面の状態から「何を表示するか」「何を書き込むか」を決める純粋関数。
// Firestore も DOM も触らない。レコードの形は src/cloud/records.ts と対。

import { visibleTodos } from '../../../public/js/lib/dayList.js'
import { comparePriority } from '../../../public/js/lib/priority.js'

export const TITLE_MAX_LENGTH = 200
export const DESCRIPTION_MAX_LENGTH = 4000

/** Mac の SQLite と同じ "YYYY-MM-DD HH:MM:SS"(UTC)。 */
export function sqlTimestamp(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ')
}

/** 端末の時計での "YYYY-MM-DD"。 */
export function localDate(now) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** 日 × TODO で決まる id。Mac 側(newSyncId)と同じ形なので二重にならない。 */
export function dayRecordId(day, todoId) {
  return `day-${day}-${todoId}`
}

/** Firestore の文書 → 画面で使う形。record は書き戻すときの土台。 */
export function toItem(id, record) {
  return { ...record.data, id, record }
}

/**
 * 書き込む1件。必ず全項目を持つ形にするのは、他の端末が見て「誰のどの版か」が
 * 常に1つに決まるようにするため(項目ごとに混ざらない)。
 */
export function buildRecord(kind, previous, changes, now) {
  return {
    kind,
    deleted: false,
    // 時計が遅れた端末でも、いま見ている版よりは必ず新しくする。
    editedAt: Math.max(now, (previous?.editedAt ?? 0) + 1),
    data: { ...previous?.data, ...changes },
  }
}

export function newTodoData(changes, now) {
  return {
    title: '',
    description: '',
    milestoneId: null,
    status: 'open',
    urgency: 1,
    importance: 1,
    dueDate: null,
    scheduledStart: null,
    scheduledEnd: null,
    completedAt: null,
    completedMilestoneId: null,
    createdAt: sqlTimestamp(now),
    ...changes,
  }
}

export function toggleDoneChanges(todo, now) {
  return todo.status === 'done'
    ? { status: 'open', completedAt: null, completedMilestoneId: null }
    : { status: 'done', completedAt: sqlTimestamp(now), completedMilestoneId: todo.milestoneId }
}

function dayEntries(dayRows) {
  return [...dayRows].sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1))
}

export function todayTodos(todos, dayRows, day) {
  return visibleTodos(dayEntries(dayRows), todos, day)
}

/** 今日のリストを ids の並びにする書き込み。期日で載っているだけの TODO も行にする。 */
export function reorderWrites(dayRows, day, ids, now) {
  const rows = new Map(dayRows.map((row) => [row.todoId, row]))
  return ids.flatMap((todoId, position) => {
    const row = rows.get(todoId)
    if (row && row.position === position && !row.removed) return []
    // 外した行・無い行がここに来るのは、期日で載っている場合だけ。
    const changes = { day, todoId, position, source: row?.source ?? 'due', removed: false }
    return [{ id: dayRecordId(day, todoId), record: buildRecord('day', row?.record, changes, now) }]
  })
}

/** 今日のリストの末尾に足す。先に今の並びを行にするのは、順番を保つため。 */
export function addToTodayWrites(todos, dayRows, day, todoId, now) {
  const listed = todayTodos(todos, dayRows, day).map((t) => t.id)
  if (listed.includes(todoId)) return []
  const previous = dayRows.find((row) => row.todoId === todoId)?.record
  // 外した行が後ろの番号を持っていることがあるので、件数ではなく最大値から。
  const position = Math.max(listed.length - 1, ...dayRows.map((row) => row.position)) + 1
  return [
    ...reorderWrites(dayRows, day, listed, now),
    { id: dayRecordId(day, todoId), record: buildRecord('day', previous, { day, todoId, position, source: 'manual', removed: false }, now) },
  ]
}

export function removeFromTodayWrite(dayRows, day, todoId, now) {
  const row = dayRows.find((r) => r.todoId === todoId)
  const changes = row ? { removed: true } : { day, todoId, position: dayRows.length, source: 'due', removed: true }
  return { id: dayRecordId(day, todoId), record: buildRecord('day', row?.record, changes, now) }
}

/** 期限が近い順、期限なしは後ろで優先順位順(Mac の一覧と同じ)。 */
export function sortTodos(todos) {
  return [...todos].sort(
    (a, b) =>
      (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') ||
      comparePriority(a, b) ||
      a.createdAt.localeCompare(b.createdAt)
  )
}

export function filterTodos(todos, query) {
  const q = query.trim().toLowerCase()
  return q ? todos.filter((t) => `${t.title}\n${t.description}`.toLowerCase().includes(q)) : todos
}

/** Mac の設定画面に貼る接続コード(src/cloud/connection.ts が読む)。 */
export function connectionCode({ projectId, apiKey, uid, email, refreshToken }) {
  const bytes = new TextEncoder().encode(JSON.stringify({ projectId, apiKey, uid, email, refreshToken }))
  const base64 = btoa(String.fromCharCode(...bytes))
  return `dc1.${base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
}
