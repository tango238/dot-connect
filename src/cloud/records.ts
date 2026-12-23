import type { Database, SQLQueryBindings } from 'bun:sqlite'
import { z } from 'zod'

// 何を Firestore に載せるか、の定義。手元の行 ⇔ 同期レコードの data の変換は
// ここだけが知っている。
//
// 載せないもの: 作業ディレクトリ・モデル・投入先・Rex のセッション・Grill・
// 添付・カレンダー URL・プロンプト履歴・設定。どれも Mac の中でしか意味が
// ないか秘密なので、クラウド側から書き換えられることもない。
//
// todos.updated_at も載せない: セッションの状態変化でも動くので、載せると
// 中身が同じ TODO を送り続け、スマホの編集に「新しい」と誤って勝ってしまう。

// 参照される側が先。適用も送信もこの順で行う。
export const KINDS = ['label', 'milestone', 'todo', 'comment', 'pullRequest', 'day'] as const
export type Kind = (typeof KINDS)[number]

export function isKind(value: string): value is Kind {
  return (KINDS as readonly string[]).includes(value)
}

/** 手元の id ⇔ syncId。無ければ null。 */
export interface IdMap {
  toSync(kind: Kind, localId: number | null): string | null
  toLocal(kind: Kind, syncId: string | null): number | null
}

export type RecordData = Readonly<Record<string, string | number | boolean | null>>

export interface LocalRecord {
  readonly localId: number
  readonly data: RecordData
  /** 台帳に無い行の「編集した時刻」と syncId の材料。 */
  readonly createdAt: string
  readonly changedAt: string
}

/** 参照先(TODO など)が手元に無く、載せる先が無い。 */
export class MissingParentError extends Error {
  override name = 'MissingParentError'
}

type Row = Record<string, string | number | null>

interface KindSpec {
  readonly table: string
  readonly changedAt: string
  toData(row: Row, ids: IdMap): RecordData
  /** localId が null なら新規。書いた行の id を返す。 */
  write(db: Database, localId: number | null, data: Readonly<Record<string, unknown>>, ids: IdMap, editedAt: string): number
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const timestamp = z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
const localDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
const level = z.number().int().min(1).max(5)
const syncId = z.string().min(1).max(200)
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/)
const title = z.string().trim().min(1).max(500)
const longText = z.string().max(100_000)

const labelData = z.object({ name: title, color, createdAt: timestamp })

const milestoneData = z.object({
  title,
  description: longText,
  color,
  startDate: date,
  targetDate: date.nullable(),
  status: z.enum(['active', 'done', 'skipped']),
  doneAt: timestamp.nullable(),
  urgency: level,
  importance: level,
  labelId: syncId.nullable(),
  createdAt: timestamp,
})

const todoData = z.object({
  title,
  description: longText,
  milestoneId: syncId.nullable(),
  status: z.enum(['open', 'done']),
  urgency: level,
  importance: level,
  dueDate: date.nullable(),
  scheduledStart: localDateTime.nullable(),
  scheduledEnd: localDateTime.nullable(),
  completedAt: timestamp.nullable(),
  completedMilestoneId: syncId.nullable(),
  createdAt: timestamp,
})

const commentData = z.object({ todoId: syncId, body: longText.min(1), createdAt: timestamp })

const pullRequestData = z.object({
  todoId: syncId,
  url: z.string().regex(/^https:\/\/github\.com\//).max(500),
  owner: z.string().max(200),
  repo: z.string().max(200),
  number: z.number().int().positive(),
  title: z.string().max(1000).nullable(),
  state: z.enum(['open', 'closed', 'merged']).nullable(),
  isDraft: z.boolean().nullable(),
  createdAt: timestamp,
})

const dayData = z.object({
  day: date,
  todoId: syncId,
  position: z.number().int(),
  source: z.enum(['manual', 'due']),
  removed: z.boolean(),
})

function insert(db: Database, table: string, columns: Record<string, SQLQueryBindings>, suffix = ''): number {
  const names = Object.keys(columns)
  const row = db
    .query(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')}) ${suffix} RETURNING id`)
    .get(...Object.values(columns)) as { id: number }
  return row.id
}

function save(db: Database, table: string, localId: number | null, columns: Record<string, SQLQueryBindings>): number {
  if (localId === null) return insert(db, table, columns)
  const sets = Object.keys(columns).map((name) => `${name} = ?`)
  db.run(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = ?`, [...Object.values(columns), localId])
  return localId
}

function requireTodo(ids: IdMap, todoId: string): number {
  const local = ids.toLocal('todo', todoId)
  if (local === null) throw new MissingParentError(`todo ${todoId}`)
  return local
}

// labels.name は UNIQUE。両側で同名を作ると取り込めないので、後から来た方に
// 番号を付ける。
function availableLabelName(db: Database, name: string, localId: number | null): string {
  const taken = db.query('SELECT 1 FROM labels WHERE name = ? AND id != ?')
  let candidate = name
  for (let n = 2; taken.get(candidate, localId ?? -1) !== null; n++) candidate = `${name} (${n})`
  return candidate
}

const SPECS: Record<Kind, KindSpec> = {
  label: {
    table: 'labels',
    changedAt: 'COALESCE(updated_at, created_at)',
    toData: (row) => ({ name: row.name!, color: row.color!, createdAt: row.created_at! }),
    write(db, localId, raw) {
      const data = labelData.parse(raw)
      return save(db, 'labels', localId, {
        name: availableLabelName(db, data.name, localId),
        color: data.color,
        created_at: data.createdAt,
      })
    },
  },
  milestone: {
    table: 'milestones',
    changedAt: 'created_at',
    toData: (row, ids) => ({
      title: row.title!,
      description: row.description ?? '',
      color: row.color ?? '#6ca4f8',
      startDate: row.start_date!,
      targetDate: row.target_date!,
      status: row.status!,
      doneAt: row.done_at!,
      urgency: row.urgency!,
      importance: row.importance!,
      labelId: ids.toSync('label', row.label_id as number | null),
      createdAt: row.created_at!,
    }),
    write(db, localId, raw, ids) {
      const data = milestoneData.parse(raw)
      return save(db, 'milestones', localId, {
        title: data.title,
        description: data.description,
        color: data.color,
        start_date: data.startDate,
        target_date: data.targetDate,
        status: data.status,
        done_at: data.doneAt,
        urgency: data.urgency,
        importance: data.importance,
        label_id: ids.toLocal('label', data.labelId),
        created_at: data.createdAt,
      })
    },
  },
  todo: {
    table: 'todos',
    changedAt: 'COALESCE(updated_at, created_at)',
    toData: (row, ids) => ({
      title: row.title!,
      description: row.description!,
      milestoneId: ids.toSync('milestone', row.milestone_id as number | null),
      status: row.status!,
      urgency: row.urgency!,
      importance: row.importance!,
      dueDate: row.due_date!,
      scheduledStart: row.scheduled_start!,
      scheduledEnd: row.scheduled_end!,
      completedAt: row.completed_at!,
      completedMilestoneId: ids.toSync('milestone', row.completed_milestone_id as number | null),
      createdAt: row.created_at!,
    }),
    write(db, localId, raw, ids, editedAt) {
      const data = todoData.parse(raw)
      const before =
        localId === null
          ? null
          : (db
              .query('SELECT completed_at, completed_milestone_id, session_state FROM todos WHERE id = ?')
              .get(localId) as { completed_at: string | null; completed_milestone_id: number | null; session_state: string | null })
      let completedMilestoneId = ids.toLocal('milestone', data.completedMilestoneId)
      // 同期を始める前に消えたマイルストーンは syncId が無く、null で往復する。
      // 完了したままの TODO なら、手元に残っている履歴を消さない。
      if (completedMilestoneId === null && data.completedAt !== null && before?.completed_at === data.completedAt) {
        completedMilestoneId = before.completed_milestone_id
      }
      const columns: Record<string, SQLQueryBindings> = {
        title: data.title,
        description: data.description,
        milestone_id: ids.toLocal('milestone', data.milestoneId),
        status: data.status,
        urgency: data.urgency,
        importance: data.importance,
        due_date: data.dueDate,
        scheduled_start: data.scheduledStart,
        scheduled_end: data.scheduledEnd,
        completed_at: data.completedAt,
        completed_milestone_id: completedMilestoneId,
        created_at: data.createdAt,
        updated_at: editedAt,
      }
      // 手元で完了にしたとき(todoRepo.complete)と同じ。Rex のセッションは閉じない。
      if (data.status === 'done' && before !== null && before.session_state !== null) columns.session_state = 'idle'
      return save(db, 'todos', localId, columns)
    },
  },
  comment: {
    table: 'todo_comments',
    changedAt: 'created_at',
    toData: (row, ids) => ({
      todoId: ids.toSync('todo', row.todo_id as number),
      body: row.body!,
      createdAt: row.created_at!,
    }),
    write(db, localId, raw, ids) {
      const data = commentData.parse(raw)
      return save(db, 'todo_comments', localId, {
        todo_id: requireTodo(ids, data.todoId),
        body: data.body,
        created_at: data.createdAt,
      })
    },
  },
  pullRequest: {
    table: 'todo_pull_requests',
    changedAt: 'created_at',
    toData: (row, ids) => ({
      todoId: ids.toSync('todo', row.todo_id as number),
      url: row.url!,
      owner: row.owner!,
      repo: row.repo!,
      number: row.number!,
      title: row.title!,
      state: row.state!,
      isDraft: row.is_draft === null ? null : row.is_draft === 1,
      createdAt: row.created_at!,
    }),
    write(db, localId, raw, ids) {
      const data = pullRequestData.parse(raw)
      return save(db, 'todo_pull_requests', localId, {
        todo_id: requireTodo(ids, data.todoId),
        url: data.url,
        owner: data.owner,
        repo: data.repo,
        number: data.number,
        title: data.title,
        state: data.state,
        is_draft: data.isDraft === null ? null : data.isDraft ? 1 : 0,
        created_at: data.createdAt,
      })
    },
  },
  day: {
    table: 'day_list',
    changedAt: 'created_at',
    toData: (row, ids) => ({
      day: row.day!,
      todoId: ids.toSync('todo', row.todo_id as number),
      position: row.position!,
      source: row.source!,
      removed: row.removed === 1,
    }),
    write(db, localId, raw, ids) {
      const data = dayData.parse(raw)
      return save(db, 'day_list', localId, {
        day: data.day,
        todo_id: requireTodo(ids, data.todoId),
        position: data.position,
        source: data.source,
        removed: data.removed ? 1 : 0,
      })
    },
  },
}

export function readRecords(db: Database, kind: Kind, ids: IdMap, localId?: number): LocalRecord[] {
  const spec = SPECS[kind]
  const where = localId === undefined ? '' : 'WHERE id = ?'
  const rows = db
    .query(`SELECT *, ${spec.changedAt} AS changed_at FROM ${spec.table} ${where} ORDER BY id ASC`)
    .all(...(localId === undefined ? [] : [localId])) as Row[]
  return rows.map((row) => ({
    localId: row.id as number,
    data: spec.toData(row, ids),
    createdAt: String(row.created_at),
    changedAt: String(row.changed_at),
  }))
}

/** @throws ZodError 形が不正 / MissingParentError 参照先が無い */
export function writeRecord(
  db: Database,
  kind: Kind,
  localId: number | null,
  data: Readonly<Record<string, unknown>>,
  ids: IdMap,
  editedAt: number
): number {
  return SPECS[kind].write(db, localId, data, ids, new Date(editedAt).toISOString().slice(0, 19).replace('T', ' '))
}

export function deleteRecord(db: Database, kind: Kind, localId: number): void {
  db.run(`DELETE FROM ${SPECS[kind].table} WHERE id = ?`, [localId])
}

/**
 * 手元で作った行の syncId。乱数ではなく行から決めるのは、
 * - 今日やることリスト(日 × TODO)と PR(TODO × URL)は、両側で別々に足しても
 *   同じ1件になるように(スマホ側 mobile/src/lib/model.js の dayRecordId と同じ形)
 * - それ以外は、同期を始める前のバックアップに戻しても二重に登録されないように
 */
export function newSyncId(kind: Kind, record: LocalRecord): string {
  if (kind === 'day') return `day-${record.data.day}-${record.data.todoId}`
  const seed = kind === 'pullRequest' ? `${record.data.todoId}|${record.data.url}` : `${record.localId}|${record.createdAt}`
  return `${kind}-${new Bun.CryptoHasher('sha256').update(`${kind}|${seed}`).digest('hex').slice(0, 24)}`
}

/** キーの順に依存しない内容の指紋。 */
export function hashData(data: Readonly<Record<string, unknown>>): string {
  const canonical = JSON.stringify(Object.keys(data).sort().map((key) => [key, data[key]]))
  return new Bun.CryptoHasher('sha256').update(canonical).digest('hex').slice(0, 32)
}
