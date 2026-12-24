import type { Database, SQLQueryBindings } from 'bun:sqlite'
import type {
  SessionState,
  Todo,
  TodoAttachment,
  TodoComment,
  TodoPullRequest,
  TodoStatus,
  DispatchMode,
} from '../types'
import { PRIORITY_DEFAULT, prioritySqlOrder } from '../services/priority'
import * as todoAttachmentRepo from './todoAttachmentRepo'
import * as todoCommentRepo from './todoCommentRepo'
import * as todoPullRequestRepo from './todoPullRequestRepo'
import { resolveUploadDirFor } from './uploadDirLocation'

interface TodoRow {
  id: number
  title: string
  description: string
  milestone_id: number | null
  milestone_title: string | null
  milestone_color: string | null
  status: TodoStatus
  urgency: number
  importance: number
  due_date: string | null
  scheduled_start: string | null
  scheduled_end: string | null
  workspace_path: string | null
  additional_workspace_paths: string
  herdr_workspace_id: string | null
  herdr_tab_id: string | null
  herdr_pane_id: string | null
  session_state: SessionState
  dispatched_at: string | null
  started_at: string | null
  completed_at: string | null
  completed_milestone_id: number | null
  model: string | null
  created_at: string
  updated_at: string | null
  grill_dir: string | null
  grilled_at: string | null
  dispatch_mode: string | null
}

const SELECT_WITH_MILESTONE = `
  SELECT
    t.id, t.title, t.description, t.milestone_id,
    m.title AS milestone_title, m.color AS milestone_color,
    t.status, t.urgency, t.importance, t.workspace_path, t.additional_workspace_paths,
    t.herdr_workspace_id, t.herdr_tab_id, t.herdr_pane_id,
    t.session_state, t.dispatched_at, t.started_at, t.completed_at, t.completed_milestone_id, t.model, t.due_date,
    t.scheduled_start, t.scheduled_end,
    t.created_at, t.updated_at, t.grill_dir, t.grilled_at, t.dispatch_mode
  FROM todos t
  LEFT JOIN milestones m ON m.id = t.milestone_id
`

// 何を updated_at の「更新」に数えるかの方針は todoTouch.ts に一箇所で書いて
// ある。このファイルは todos への UPDATE を自前で持っているので touchTodo() を
// 呼ばず SET 句に畳んでいるだけで、線引きの根拠はあちらを見ること。

// 期限ありが先(期限の昇順 — 過期が自然に最上部に来る)、期限なしはその後ろ
// で優先順位順(緊急度+重要度、services/priority.ts)。同順位は id 昇順で
// 安定させる。完了状態はここでは考慮しない——完了のグループ分けはフロントの
// 責務(renderTodoList)。
const ORDER_BY_DUE_THEN_PRIORITY = `
  ORDER BY
    CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END,
    t.due_date ASC,
    ${prioritySqlOrder('t')},
    t.id ASC
`

function mapRow(
  row: TodoRow,
  pullRequests: TodoPullRequest[] = [],
  attachments: TodoAttachment[] = [],
  comments: TodoComment[] = []
): Todo {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    milestoneId: row.milestone_id,
    milestoneTitle: row.milestone_title,
    milestoneColor: row.milestone_color,
    status: row.status,
    urgency: row.urgency,
    importance: row.importance,
    dueDate: row.due_date,
    scheduledStart: row.scheduled_start,
    scheduledEnd: row.scheduled_end,
    workspacePath: row.workspace_path,
    additionalWorkspacePaths: JSON.parse(row.additional_workspace_paths) as string[],
    herdrWorkspaceId: row.herdr_workspace_id,
    herdrTabId: row.herdr_tab_id,
    herdrPaneId: row.herdr_pane_id,
    sessionState: row.session_state,
    dispatchedAt: row.dispatched_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    completedMilestoneId: row.completed_milestone_id,
    model: row.model,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    grillDir: row.grill_dir,
    grilledAt: row.grilled_at,
    dispatchMode: row.dispatch_mode === 'herdr' || row.dispatch_mode === 'self' ? row.dispatch_mode : null,
    pullRequests,
    attachments,
    comments,
  }
}

// 比較用: 末尾の / の有無は同じディレクトリとみなす(ルートの "/" はそのまま)。
function pathKey(path: string): string {
  return path.replace(/\/+$/, '') || '/'
}

// 追加の作業ディレクトリの不変条件はここだけが持つ: 前後の空白を落とし、空と
// 重複と作業ディレクトリ(primary)そのものを除く。primary が無ければ空。
function normalizeAdditionalPaths(primary: string | null, paths: readonly string[]): string[] {
  if (primary === null) return []
  const seen = new Set([pathKey(primary.trim())])
  const result: string[] = []
  for (const raw of paths) {
    const path = raw.trim()
    if (path.length === 0 || seen.has(pathKey(path))) continue
    seen.add(pathKey(path))
    result.push(path)
  }
  return result
}

export function listAll(db: Database): Todo[] {
  const rows = db.query(`${SELECT_WITH_MILESTONE} ${ORDER_BY_DUE_THEN_PRIORITY}`).all() as TodoRow[]
  // One extra query for every todo's PR links, not one per todo — see
  // groupAllByTodoId's comment in todoPullRequestRepo.ts. Attachments are
  // read the same way.
  const pullRequestsByTodoId = todoPullRequestRepo.groupAllByTodoId(db)
  const attachmentsByTodoId = todoAttachmentRepo.groupAllByTodoId(db, resolveUploadDirFor(db))
  const commentsByTodoId = todoCommentRepo.groupAllByTodoId(db)
  return rows.map((row) =>
    mapRow(
      row,
      pullRequestsByTodoId.get(row.id) ?? [],
      attachmentsByTodoId.get(row.id) ?? [],
      commentsByTodoId.get(row.id) ?? []
    )
  )
}

export function getById(db: Database, id: number): Todo | null {
  const row = db
    .query(`${SELECT_WITH_MILESTONE} WHERE t.id = ?`)
    .get(id) as TodoRow | null
  return row
    ? mapRow(
        row,
        todoPullRequestRepo.listByTodoId(db, id),
        todoAttachmentRepo.listByTodoId(db, id, resolveUploadDirFor(db)),
        todoCommentRepo.listByTodoId(db, id)
      )
    : null
}

export interface CreateTodoInput {
  readonly title: string
  readonly description?: string
  readonly milestoneId?: number | null
  // 1〜5(schemas.ts が検査)。省略は 1(最低)。
  readonly urgency?: number
  readonly importance?: number
  readonly dueDate?: string | null
  // 両方入れるか両方省くか(schemas.ts が保証する)。片方だけ渡されたら、
  // 渡されなかった方は null になる —— 予定は常にペアで読む前提なので、
  // 半端な行を作らないよう呼び出し側で揃えること。
  readonly scheduledStart?: string | null
  readonly scheduledEnd?: string | null
  readonly workspacePath?: string | null
  readonly additionalWorkspacePaths?: readonly string[]
  readonly model?: string | null
}

export function create(db: Database, input: CreateTodoInput): Todo {
  const result = db
    .query(
      `INSERT INTO todos (title, description, milestone_id, urgency, importance, workspace_path, additional_workspace_paths, model, due_date, scheduled_start, scheduled_end) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
    )
    .get(
      input.title,
      input.description ?? '',
      input.milestoneId ?? null,
      input.urgency ?? PRIORITY_DEFAULT,
      input.importance ?? PRIORITY_DEFAULT,
      input.workspacePath ?? null,
      JSON.stringify(normalizeAdditionalPaths(input.workspacePath ?? null, input.additionalWorkspacePaths ?? [])),
      input.model ?? null,
      input.dueDate ?? null,
      input.scheduledStart ?? null,
      input.scheduledEnd ?? null
    ) as { id: number }
  const created = getById(db, result.id)
  if (!created) {
    throw new Error(`Failed to load todo ${result.id} immediately after insert`)
  }
  return created
}

export interface UpdateTodoInput {
  readonly title?: string
  readonly description?: string
  readonly milestoneId?: number | null
  readonly urgency?: number
  readonly importance?: number
  // Same undefined/null convention as workspacePath/model below: undefined
  // leaves the stored due date untouched, null explicitly clears it.
  readonly dueDate?: string | null
  // 予定の開始・終了。undefined は据え置き、null は予定の解除。片方だけの
  // 更新は意味を持たない(常にペア)ので、API 層で両方同時の指定を要求する。
  readonly scheduledStart?: string | null
  readonly scheduledEnd?: string | null
  // undefined leaves the stored path untouched; null explicitly clears it
  // (same convention as milestoneId).
  readonly workspacePath?: string | null
  // undefined は据え置き、[] で空にする。workspacePath だけを変えても、
  // 保存済みの値をその新しい workspacePath に合わせて整え直す。
  readonly additionalWorkspacePaths?: readonly string[]
  // Same undefined/null convention as workspacePath: undefined leaves the
  // stored model untouched, null clears it back to "use claude's default".
  readonly model?: string | null
  // rex / 自分 の明示指定。undefined は据え置き、null は「自動」に戻す。
  readonly dispatchMode?: DispatchMode
}

export function update(db: Database, id: number, input: UpdateTodoInput): Todo | null {
  const existing = getById(db, id)
  if (existing === null) {
    return null
  }

  const sets: string[] = []
  const values: SQLQueryBindings[] = []

  if (input.title !== undefined) {
    sets.push('title = ?')
    values.push(input.title)
  }
  if (input.description !== undefined) {
    sets.push('description = ?')
    values.push(input.description)
  }
  if (input.milestoneId !== undefined) {
    sets.push('milestone_id = ?')
    values.push(input.milestoneId)
  }
  if (input.urgency !== undefined) {
    sets.push('urgency = ?')
    values.push(input.urgency)
  }
  if (input.importance !== undefined) {
    sets.push('importance = ?')
    values.push(input.importance)
  }
  if (input.dueDate !== undefined) {
    sets.push('due_date = ?')
    values.push(input.dueDate)
  }
  if (input.scheduledStart !== undefined) {
    sets.push('scheduled_start = ?')
    values.push(input.scheduledStart)
  }
  if (input.scheduledEnd !== undefined) {
    sets.push('scheduled_end = ?')
    values.push(input.scheduledEnd)
  }
  if (input.workspacePath !== undefined) {
    sets.push('workspace_path = ?')
    values.push(input.workspacePath)
  }
  if (input.workspacePath !== undefined || input.additionalWorkspacePaths !== undefined) {
    const primary = input.workspacePath !== undefined ? input.workspacePath : existing.workspacePath
    const additional = input.additionalWorkspacePaths ?? existing.additionalWorkspacePaths
    sets.push('additional_workspace_paths = ?')
    values.push(JSON.stringify(normalizeAdditionalPaths(primary, additional)))
  }
  if (input.model !== undefined) {
    sets.push('model = ?')
    values.push(input.model)
  }
  if (input.dispatchMode !== undefined) {
    sets.push('dispatch_mode = ?')
    values.push(input.dispatchMode)
  }

  // sets が空なら SQL 自体を撃たない(既存の挙動)。updated_at もその中に置く
  // ので、何も変えない PATCH で最終更新だけが進むことはない。
  if (sets.length > 0) {
    sets.push(`updated_at = datetime('now')`)
    values.push(id)
    db.run(`UPDATE todos SET ${sets.join(', ')} WHERE id = ?`, values)
  }

  return getById(db, id)
}

export function complete(db: Database, id: number): Todo | null {
  const existing = getById(db, id)
  if (existing === null) {
    return null
  }
  const nextSessionState = existing.sessionState !== null ? 'idle' : null
  db.run(
    `UPDATE todos SET
       status = 'done', completed_at = datetime('now'), session_state = ?,
       completed_milestone_id = milestone_id, updated_at = datetime('now')
     WHERE id = ?`,
    [nextSessionState, id]
  )
  return getById(db, id)
}

export function reopen(db: Database, id: number): Todo | null {
  if (getById(db, id) === null) {
    return null
  }
  db.run(
    `UPDATE todos SET
       status = 'open', completed_at = NULL, completed_milestone_id = NULL,
       updated_at = datetime('now')
     WHERE id = ?`,
    [id]
  )
  return getById(db, id)
}

export function remove(db: Database, id: number): boolean {
  const result = db.run(`DELETE FROM todos WHERE id = ?`, [id])
  return result.changes > 0
}

/** 取りかかった時刻を記録する。すでにあれば変えない。 */
export function markStarted(db: Database, id: number): Todo | null {
  db.run(
    `UPDATE todos SET started_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ? AND status != 'done' AND started_at IS NULL`,
    [id]
  )
  return getById(db, id)
}

export interface DispatchInfo {
  readonly herdrWorkspaceId: string
  readonly herdrTabId: string
  readonly herdrPaneId: string
}

export function markDispatched(db: Database, id: number, info: DispatchInfo): Todo {
  db.run(
    `UPDATE todos SET
       herdr_workspace_id = ?, herdr_tab_id = ?, herdr_pane_id = ?,
       session_state = 'working', dispatched_at = datetime('now'),
       updated_at = datetime('now')
     WHERE id = ?`,
    [info.herdrWorkspaceId, info.herdrTabId, info.herdrPaneId, id]
  )
  const todo = getById(db, id)
  if (!todo) {
    throw new Error(`Failed to load todo ${id} after marking dispatched`)
  }
  return todo
}

// 既に動いている Rex のペインを TODO のセッションとして記録する(rex
// セッション側から「このセッションをこの TODO に紐づけて」と頼まれたとき。
// sessionService.attachSession 参照)。markDispatched と違って、ペインは
// dot-connect が作ったものではないので状態は Rex の実測値をそのまま入れる。
// dispatched_at は「セッションが付いた時刻」として埋める —— statusSync の
// 起動直後の猶予判定と、詳細ダイアログの「投入」行がこれを見るため。
export function attachSession(db: Database, id: number, info: DispatchInfo, state: SessionState): Todo {
  db.run(
    `UPDATE todos SET
       herdr_workspace_id = ?, herdr_tab_id = ?, herdr_pane_id = ?,
       session_state = ?, dispatched_at = datetime('now'), started_at = COALESCE(started_at, datetime('now')),
       updated_at = datetime('now')
     WHERE id = ?`,
    [info.herdrWorkspaceId, info.herdrTabId, info.herdrPaneId, state, id]
  )
  const todo = getById(db, id)
  if (!todo) {
    throw new Error(`Failed to load todo ${id} after attaching a session`)
  }
  return todo
}

// 同じペインを2つの TODO が持たないようにするための逆引き。
export function findByHerdrPaneId(db: Database, paneId: string): Todo | null {
  const row = db
    .query(`${SELECT_WITH_MILESTONE} WHERE t.herdr_pane_id = ? LIMIT 1`)
    .get(paneId) as TodoRow | null
  return row ? getById(db, row.id) : null
}

export function updateSessionState(db: Database, id: number, state: SessionState): void {
  // statusSync は状態が実際に変わったときしかここを呼ばないので、最終更新に
  // 数えても背景同期のたびに並びが揺れることはない。
  db.run(`UPDATE todos SET session_state = ?, updated_at = datetime('now') WHERE id = ?`, [state, id])
}

// Clears a todo's rex session linkage entirely: used when a dispatch fails
// after the workspace was already recorded (roll back to "never dispatched"),
// and when statusSync finds the recorded pane no longer exists in rex at
// all (the workspace was closed outside of dot-connect).
// 完了時の後片付け: 閉じたペインへの参照だけを外す。
//
// clearDispatch と違って dispatched_at は残す —— あちらは「投入を無かった
// ことにする」ロールバックだが、こちらでは投入は実際に起きている。消すと
// 詳細ダイアログの「投入」行(todoDetail.js)が復元不能に空になる。
//
// expected と一致するときだけ消すのは、閉じる操作(最大10秒ブロックしうる)の
// 最中に reopen → 再dispatch が走る可能性があるため。無条件に消すと新しい
// 紐付けを潰してワークスペースを孤児にする。条件を SQL 側に置いて、読んでから
// 書くまでの隙間を無くす。
export function clearSessionIfWorkspace(db: Database, id: number, expected: string): void {
  db.run(
    `UPDATE todos SET
       herdr_workspace_id = NULL, herdr_tab_id = NULL, herdr_pane_id = NULL,
       session_state = NULL, updated_at = datetime('now')
     WHERE id = ? AND herdr_workspace_id = ?`,
    [id, expected]
  )
}

export function clearDispatch(db: Database, id: number): void {
  db.run(
    `UPDATE todos SET
       herdr_workspace_id = NULL, herdr_tab_id = NULL, herdr_pane_id = NULL,
       session_state = NULL, dispatched_at = NULL, updated_at = datetime('now')
     WHERE id = ?`,
    [id]
  )
}

// Grill の作業ディレクトリを記録する(null で外す)。ディレクトリそのものの
// 作成・削除は grillService.ts の責務で、ここは列を書くだけ。
export function setGrillDir(db: Database, id: number, dir: string | null): void {
  db.run(`UPDATE todos SET grill_dir = ?, updated_at = datetime('now') WHERE id = ?`, [dir, id])
}

/** Grilled の反映が済んだ印。自動投入の候補条件に使う。 */
export function markGrilled(db: Database, id: number): void {
  db.run(`UPDATE todos SET grilled_at = datetime('now') WHERE id = ?`, [id])
}
