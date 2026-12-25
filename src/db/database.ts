import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { migrateLegacySingleCalendar } from './calendarRepo'
import { backfillHistoricalData, ensureColumn, rebuildLegacyTables } from './migrations'

const MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS labels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    color TEXT NOT NULL DEFAULT '#8b96a5',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS milestones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT DEFAULT '',
    color TEXT DEFAULT '#6ca4f8',
    start_date TEXT NOT NULL,
    target_date TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','done','skipped')),
    done_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS todos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    milestone_id INTEGER REFERENCES milestones(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','done')),
    workspace_path TEXT,
    herdr_workspace_id TEXT,
    herdr_tab_id TEXT,
    herdr_pane_id TEXT,
    session_state TEXT CHECK(session_state IN ('working','blocked','done','idle') OR session_state IS NULL),
    dispatched_at TEXT,
    completed_at TEXT,
    -- Historical snapshot of milestone_id at completion time: deliberately
    -- no FK, so it survives the milestone later being deleted (see
    -- migrations.ts for the rebuild that fixes installs that had one).
    completed_milestone_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS dispatch_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    -- Nullable + ON DELETE SET NULL: an append-only dispatch log that must
    -- survive the todo itself being deleted later.
    todo_id INTEGER REFERENCES todos(id) ON DELETE SET NULL,
    dispatched_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS prompt_snippets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS prompt_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    body TEXT NOT NULL,
    used_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  // Registered working directories offered as input assistance when setting
  // a TODO's workspace_path. Deliberately NOT referenced by any FK from
  // todos — workspace_path stays a plain string copy (see workspaceRepo.ts).
  `CREATE TABLE IF NOT EXISTS workspaces (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    path TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT
  )`,
  // Recently-used workspace paths, recorded on successful dispatch only (so
  // a path that was merely typed into a form and never actually run in
  // never pollutes the list). Same shape and semantics as prompt_history —
  // both are driven by the shared helper in recencyHistory.ts.
  `CREATE TABLE IF NOT EXISTS workspace_path_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL,
    used_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  // GitHub Pull Requests linked to a TODO.
  //
  // ON DELETE CASCADE (unlike dispatch_events, which deliberately survives
  // its todo): a PR link is descriptive metadata belonging to the todo, not
  // an audit record, so it has no meaning once the todo is gone.
  //
  // UNIQUE(todo_id, url) works only because url is stored canonicalized —
  // see pullRequestUrl.ts. state/title/is_draft are a nullable snapshot: a
  // URL registers successfully even when `gh` can't be reached, in which
  // case fetch_error holds why ("keep the record, note the failure").
  `CREATE TABLE IF NOT EXISTS todo_pull_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    owner TEXT NOT NULL,
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    title TEXT,
    state TEXT CHECK(state IN ('open','closed','merged') OR state IS NULL),
    is_draft INTEGER,
    fetched_at TEXT,
    fetch_error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(todo_id, url)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_todo_pull_requests_todo_id ON todo_pull_requests(todo_id)`,
  // Files attached to a TODO. Same CASCADE reasoning as todo_pull_requests:
  // an attachment belongs to its todo and has no meaning once it is gone.
  //
  // stored_name と original_name を分けているのは、保存先フォルダの中では名前
  // が必ず一意でなければならない(同じ `report.pdf` を複数のTODOに付けられる)
  // 一方で、画面に出す名前は人が付けた元の名前でなければ意味が無いため。
  // stored_name は attachmentStorage.ts が UUID から作る。
  //
  // 絶対パスは保存しない: `<uploadDir>/<stored_name>` として読み出し時に組み
  // 立てる(todoAttachmentRepo.ts)。保存先フォルダを設定で変えたときに、行に
  // 焼かれた古いパスが取り残されないようにするため。
  `CREATE TABLE IF NOT EXISTS todo_attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
    stored_name TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_todo_attachments_todo_id ON todo_attachments(todo_id)`,
  // 作業ログ: TODOに人が書き足すコメント。追記専用(編集なし・削除あり)で、
  // 古い順に読む。CASCADE の理由は todo_pull_requests と同じ —— TODOが消え
  // れば、そのTODOの作業ログにも意味は無い。
  `CREATE TABLE IF NOT EXISTS todo_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_todo_comments_todo_id ON todo_comments(todo_id)`,
  // Generic key/value settings store, so later settings can land here too
  // without a new table each time — the meaning of each value belongs to
  // the service reading it (e.g. uploadDirService.ts), not to this table.
  `CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  // 同期する Google カレンダー(iCal 非公開 URL)と、取得した ICS のキャッシュ
  // (calendarRepo.ts)。URL は秘密なので API トークン経由では読めない。
  `CREATE TABLE IF NOT EXISTS calendars (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#8b96a5',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS calendar_cache (
    calendar_id INTEGER PRIMARY KEY REFERENCES calendars(id) ON DELETE CASCADE,
    ics TEXT NOT NULL,
    fetched_at TEXT NOT NULL
  )`,
  // 「今日やることリスト」(dayListRepo.ts)。removed=1 は「外した」の記録で、
  // 期日がその日の TODO がまた自動で入らないようにする。
  `CREATE TABLE IF NOT EXISTS day_list (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    day TEXT NOT NULL,
    todo_id INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'manual' CHECK(source IN ('manual','due')),
    removed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(day, todo_id)
  )`,
  // Firestore 同期の台帳(cloud/cloudSync.ts)。手元の行と、端末をまたいで
  // 重ならない sync_id の対応、最後に見た内容(hash)、未送信(dirty)を持つ。
  // 元の表に列を足さないのは、接続していない人の DB を今のまま保つため。
  // 削除した行も deleted=1 で残し、削除を相手に伝える。local_id は AUTOINCREMENT
  // で再利用されないので、削除後も対応として残せる。
  `CREATE TABLE IF NOT EXISTS sync_records (
    sync_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    local_id INTEGER NOT NULL,
    hash TEXT NOT NULL,
    edited_at INTEGER NOT NULL,
    dirty INTEGER NOT NULL DEFAULT 1,
    deleted INTEGER NOT NULL DEFAULT 0,
    UNIQUE(kind, local_id)
  )`,
  // スマホからの Rex 投入(cloud/remoteDispatch.ts)。どの端末を信頼するか
  // (trusted_at)は、ここにだけ持つ。Firestore には判断の材料を置かない。
  `CREATE TABLE IF NOT EXISTS cloud_devices (
    fingerprint TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    public_key TEXT NOT NULL,
    created_at TEXT NOT NULL,
    trusted_at TEXT,
    edited_at INTEGER NOT NULL,
    dirty INTEGER NOT NULL DEFAULT 0
  )`,
  // 扱った投入依頼。同じ依頼を二度投入しないための記録でもあるので、消さない。
  `CREATE TABLE IF NOT EXISTS cloud_dispatches (
    request_id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('running','done','failed')),
    message TEXT,
    handled_at INTEGER NOT NULL,
    edited_at INTEGER NOT NULL,
    dirty INTEGER NOT NULL DEFAULT 0
  )`,
]

// `backfill` runs once, right after the column is first added, so values
// that lived in an older column can be carried over (and never re-applied).
const ADDITIVE_COLUMNS: readonly { table: string; column: string; definition: string; backfill?: string }[] = [
  { table: 'todos', column: 'completed_milestone_id', definition: 'INTEGER' },
  { table: 'todos', column: 'description', definition: "TEXT NOT NULL DEFAULT ''" },
  {
    table: 'milestones',
    column: 'label_id',
    definition: 'INTEGER REFERENCES labels(id) ON DELETE SET NULL',
  },
  {
    table: 'todos',
    column: 'priority',
    definition: "TEXT NOT NULL DEFAULT 'none' CHECK(priority IN ('none','low','high'))",
  },
  // NULL means "use claude's own default model" (no --model flag on
  // dispatch) — see modelValidation.ts for the allowlist checked before this
  // value is ever used to build a command.
  { table: 'todos', column: 'model', definition: 'TEXT' },
  // 日付のみ(YYYY-MM-DD)。NULL は「期限なし」。時刻もタイムゾーンも持た
  // ないので、比較はローカル日付との文字列比較で行う(todayIso 参照)。
  { table: 'todos', column: 'due_date', definition: 'TEXT' },
  // 最終更新時刻。labels/workspaces/prompt_snippets と同じ「作成直後は NULL、
  // 初回更新で初めて値が入る」規約で、読む側は updated_at ?? created_at を
  // 最終更新として扱う(todoTouch.ts と lastActivityAt を参照)。
  //
  // NOT NULL DEFAULT (datetime('now')) にできないのは SQLite の制約:
  // ALTER TABLE ADD COLUMN の DEFAULT は定数でなければならず、既存DBへ後から
  // 足せなくなる。バックフィルするより NULL のままにして読み出し側で
  // created_at に落とす方が、「一度も触っていない」を正直に残せる。
  { table: 'todos', column: 'updated_at', definition: 'TEXT' },
  // Grill(TODOの内容を対話で詰める)の作業用一時ディレクトリ。Grill 中だけ
  // 値が入り、Grilled で確定・取り消し・完了・削除のいずれかで NULL に戻る
  // (grillService.ts 参照)。
  { table: 'todos', column: 'grill_dir', definition: 'TEXT' },
  // Grilled(Grill の結果を TODO に反映)した時刻。自動投入は、これが入って
  // いる(=内容が詰まっている)TODO だけを候補にする。
  { table: 'todos', column: 'grilled_at', definition: 'TEXT' },
  // Rex に投入する TODO か自分でやる TODO かの明示指定('herdr' / 'self')。
  // NULL は自動(作業ディレクトリか Grilled があれば rex)。types.ts 参照。
  { table: 'todos', column: 'dispatch_mode', definition: 'TEXT' },
  // 追加の作業ディレクトリ(JSON の文字列配列)。形の保証は todoRepo.ts。
  { table: 'todos', column: 'additional_workspace_paths', definition: "TEXT NOT NULL DEFAULT '[]'" },
  // 1日スケジュールに置く予定の開始・終了("YYYY-MM-DDTHH:MM" のローカル
  // 時刻、タイムゾーン無し)。両方 NULL が「予定なし」。片方だけ入ることは
  // ない(schemas.ts が両方同時の指定を要求する)。期日 due_date とは独立。
  { table: 'todos', column: 'scheduled_start', definition: 'TEXT' },
  { table: 'todos', column: 'scheduled_end', definition: 'TEXT' },
  // 緊急度・重要度(1〜5)。旧 priority(none/low/high)は緊急度へ移す:
  // high → 5、low → 3、none → 1。priority 列は CHECK 制約があって落とせない
  // (SQLite の DROP COLUMN は制約付き列を断る)ので残すが、以後は読まない。
  {
    table: 'todos',
    column: 'urgency',
    definition: 'INTEGER NOT NULL DEFAULT 1 CHECK(urgency BETWEEN 1 AND 5)',
    backfill: "UPDATE todos SET urgency = CASE priority WHEN 'high' THEN 5 WHEN 'low' THEN 3 ELSE 1 END",
  },
  { table: 'todos', column: 'importance', definition: 'INTEGER NOT NULL DEFAULT 1 CHECK(importance BETWEEN 1 AND 5)' },
  { table: 'milestones', column: 'urgency', definition: 'INTEGER NOT NULL DEFAULT 1 CHECK(urgency BETWEEN 1 AND 5)' },
  { table: 'milestones', column: 'importance', definition: 'INTEGER NOT NULL DEFAULT 1 CHECK(importance BETWEEN 1 AND 5)' },
]

// bun:sqlite's { create: true } creates the DB *file* but not missing parent
// directories, so a fresh checkout without data/ yet would fail to start.
function ensureParentDirectory(path: string): void {
  if (path === ':memory:') {
    return
  }
  mkdirSync(dirname(path), { recursive: true })
}

export function createDatabase(path: string): Database {
  ensureParentDirectory(path)
  const db = new Database(path, { create: true })
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  for (const migration of MIGRATIONS) {
    db.exec(migration)
  }
  for (const { table, column, definition, backfill } of ADDITIVE_COLUMNS) {
    if (ensureColumn(db, table, column, definition) && backfill !== undefined) {
      db.exec(backfill)
    }
  }
  rebuildLegacyTables(db)
  backfillHistoricalData(db)
  migrateLegacySingleCalendar(db)
  return db
}
