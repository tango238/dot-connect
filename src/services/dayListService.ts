import type { Database } from 'bun:sqlite'
import * as dayListRepo from '../db/dayListRepo'
import * as todoRepo from '../db/todoRepo'
import type { Todo } from '../types'
import { NotFoundError } from './errors'

// 「今日やることリスト」。何が載るかの判定(期日で自動で入る分を含む)は
// 画面側 public/js/lib/dayList.js と同じ規則。

export interface DayList {
  readonly date: string
  readonly entries: readonly dayListRepo.DayListEntry[]
  /** 直近の前のリスト(候補の「前回の未完了」用)。無ければ null。 */
  readonly previous: { readonly date: string; readonly entries: readonly dayListRepo.DayListEntry[] } | null
}

export function getDayList(db: Database, date: string): DayList {
  const prev = dayListRepo.previousDay(db, date)
  return {
    date,
    entries: dayListRepo.listEntries(db, date),
    previous: prev === null ? null : { date: prev, entries: dayListRepo.listEntries(db, prev) },
  }
}

// 行が無いまま期日で載っている TODO を行にする。順番を持たせる前に必ず通す。
// 並びは画面の表示順(優先順位の高い順、同点は緊急度、id)にそろえる。
function materializeDue(db: Database, date: string): void {
  const rows = db
    .query(
      `SELECT id FROM todos WHERE due_date = ?
         AND id NOT IN (SELECT todo_id FROM day_list WHERE day = ?)
       ORDER BY urgency + importance DESC, urgency DESC, id ASC`
    )
    .all(date, date) as { id: number }[]
  for (const row of rows) dayListRepo.put(db, date, row.id, 'due')
}

function isListed(entry: dayListRepo.DayListEntry, todo: Todo | null, date: string): boolean {
  return !entry.removed && todo !== null && (entry.source === 'manual' || todo.dueDate === date)
}

/**
 * 末尾に足す。すでに載っていれば並びを変えない。
 * @throws NotFoundError TODO が無いとき
 */
export function addToDayList(db: Database, date: string, todoId: number): DayList {
  const todo = todoRepo.getById(db, todoId)
  if (todo === null) throw new NotFoundError(`Todo ${todoId} not found`)
  db.transaction(() => {
    materializeDue(db, date)
    const entry = dayListRepo.listEntries(db, date).find((e) => e.todoId === todoId)
    if (!entry || !isListed(entry, todo, date)) dayListRepo.put(db, date, todoId, 'manual')
  })()
  return getDayList(db, date)
}

/** リストから外す(TODO は消えない)。 */
export function removeFromDayList(db: Database, date: string, todoId: number): DayList {
  if (todoRepo.getById(db, todoId) === null) throw new NotFoundError(`Todo ${todoId} not found`)
  dayListRepo.markRemoved(db, date, todoId)
  return getDayList(db, date)
}

/** 並びを与えられた順にする。列挙されなかった行は元の相対順のまま後ろへ。 */
export function reorderDayList(db: Database, date: string, todoIds: readonly number[]): DayList {
  db.transaction(() => {
    materializeDue(db, date)
    const current = dayListRepo.listEntries(db, date).map((e) => e.todoId)
    const known = new Set(current)
    const ordered = [...new Set(todoIds.filter((id) => known.has(id)))]
    const rest = current.filter((id) => !ordered.includes(id))
    ;[...ordered, ...rest].forEach((id, position) => dayListRepo.setPosition(db, date, id, position))
  })()
  return getDayList(db, date)
}
