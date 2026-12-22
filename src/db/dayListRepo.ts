import type { Database } from 'bun:sqlite'

// 「今日やることリスト」(day_list)。日付ごとに TODO の id を順番つきで持つ。
// TODO 自体の状態は todos を見る。TODO が消えれば CASCADE で一緒に消える。
//
// 期日がその日の TODO は行が無くてもリストに出る(画面側 lib/dayList.js)。
// そのため、外した TODO は行を消さず removed=1 で残す —— 消すと期日から
// また自動で入ってしまう。

export type DayListSource = 'manual' | 'due'

export interface DayListEntry {
  readonly todoId: number
  // 'due' は期日がその日だから載っている行(並べ替えなどで行になったもの)。
  // 期日が別の日に変われば、その日のリストから消える。
  readonly source: DayListSource
  readonly removed: boolean
}

interface Row {
  todo_id: number
  source: DayListSource
  removed: number
}

/** 並び順の全行(外した行も含む)。 */
export function listEntries(db: Database, day: string): DayListEntry[] {
  const rows = db
    .query(`SELECT todo_id, source, removed FROM day_list WHERE day = ? ORDER BY position ASC, id ASC`)
    .all(day) as Row[]
  return rows.map((r) => ({ todoId: r.todo_id, source: r.source, removed: r.removed === 1 }))
}

function nextPosition(db: Database, day: string): number {
  const row = db.query(`SELECT COALESCE(MAX(position), -1) + 1 AS next FROM day_list WHERE day = ?`).get(day) as { next: number }
  return row.next
}

/** 末尾に足す。行があれば(外した行も含めて)末尾に移して生き返らせる。 */
export function put(db: Database, day: string, todoId: number, source: DayListSource): void {
  db.run(
    `INSERT INTO day_list (day, todo_id, position, source, removed) VALUES (?, ?, ?, ?, 0)
     ON CONFLICT(day, todo_id) DO UPDATE SET position = excluded.position, source = excluded.source, removed = 0`,
    [day, todoId, nextPosition(db, day), source]
  )
}

/** 外す。行が無ければ(期日で出ているだけの TODO)外した印の行を作る。 */
export function markRemoved(db: Database, day: string, todoId: number): void {
  db.run(
    `INSERT INTO day_list (day, todo_id, position, source, removed) VALUES (?, ?, ?, 'due', 1)
     ON CONFLICT(day, todo_id) DO UPDATE SET removed = 1`,
    [day, todoId, nextPosition(db, day)]
  )
}

export function setPosition(db: Database, day: string, todoId: number, position: number): void {
  db.run(`UPDATE day_list SET position = ? WHERE day = ? AND todo_id = ?`, [position, day, todoId])
}

/** day より前で、リストに何か載っている直近の日。無ければ null。 */
export function previousDay(db: Database, day: string): string | null {
  const row = db.query(`SELECT MAX(day) AS day FROM day_list WHERE day < ? AND removed = 0`).get(day) as { day: string | null }
  return row.day
}
