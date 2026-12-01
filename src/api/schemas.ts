import { z } from 'zod'

const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

function isRealCalendarDate(value: string): boolean {
  const parts = value.split('-').map(Number)
  const year = parts[0] ?? 0
  const month = parts[1] ?? 0
  const day = parts[2] ?? 0
  const date = new Date(year, month - 1, day)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
}

const dateString = z
  .string()
  .regex(DATE_PATTERN, 'Expected YYYY-MM-DD')
  .refine(isRealCalendarDate, 'Not a real calendar date')

const colorString = z.string().regex(COLOR_PATTERN, 'Expected a #RRGGBB hex color')

function targetOnOrAfterStart(data: { startDate?: string; targetDate?: string | null }): boolean {
  if (data.startDate === undefined || data.targetDate === undefined || data.targetDate === null) {
    return true
  }
  return data.targetDate >= data.startDate
}

function dateOrderIssue(): { message: string; path: string[] } {
  return { message: 'targetDate must be on or after startDate', path: ['targetDate'] }
}

const todoDescription = z.string().trim().max(4000)
// Unbounded titles are a real hazard here, not just a UX nicety: a custom
// dispatch prompt can reference {{title}} many times, so an unbounded title
// is amplified into an enormous herdr `pane run` argv (see buildTaskPrompt's
// own output-length guard in dispatchService.ts).
const TITLE_MAX_LENGTH = 200

// 緊急度・重要度(1〜5)。範囲は services/priority.ts の MIN/MAX と同じ。
const priorityLevel = z.number().int().min(1).max(5)

// F6: shared with the registered-workspace schemas further below, so a
// TODO's own workspacePath is bounded/shaped the same way as a registered
// workspace's path (previously only the latter had any limit at all — that
// asymmetry meant a TODO could carry an unbounded or relative workspacePath
// straight through to herdr's `workspace create --cwd <path>`, which is not
// a shell-injection risk (argv array, no shell involved) but does let a
// oversized value through and lets herdr fail loudly and confusingly (502)
// on a relative path instead of failing fast here with a clear message.
const WORKSPACE_PATH_MAX_LENGTH = 500
const ABSOLUTE_PATH_MESSAGE = '絶対パスを指定してください'

function isAbsolutePath(value: string): boolean {
  return value.startsWith('/')
}

// 追加の作業ディレクトリは herdr が生きたシェルに打ち込むコマンド行に入る
// (dispatchService.ts の buildAgentCommand)。改行などの制御文字はクォートの
// 外で効いてしまうので受け付けない。作業ディレクトリ本体も同じ規則にそろえる。
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f-\u009f]/
const CONTROL_CHARACTER_MESSAGE = 'パスに制御文字(改行など)は使えません'

function hasNoControlCharacters(value: string): boolean {
  return !CONTROL_CHARACTER_PATTERN.test(value)
}

// A blank form field (empty string, or whitespace-only) is treated the same
// as not providing a path at all — coerced to null — rather than a 400.
// Without this, a whitespace-only value would pass a bare `.min(1)` check
// (which only looks at raw length, before any trimming) and get stored
// verbatim, silently slipping past dispatch's "workspacePath must be set"
// check later since a whitespace string is still non-null/non-undefined.
// Also accepts a literal `null` directly, so PATCH can explicitly clear an
// already-set path (create has nothing to clear, but accepting null there
// too is harmless and keeps the two schemas symmetric). The max-length and
// absolute-path checks run BEFORE the blank-to-null transform, on the raw
// trimmed string, and only reject when it's non-blank-and-not-absolute — a
// blank value always still coerces to null rather than getting a 400 in the
// wrong direction. This only governs NEW input: existing rows with a
// legacy relative/oversized workspacePath (from before this validation
// existed) are read back unvalidated — GET is never re-checked here.
//
// Built with `.nullable()` (not `z.union([..., z.null()])`) deliberately:
// zod reports a failure inside a plain string-vs-null union — once nested in
// an object, as every field here is — as a single top-level "Invalid input"
// on the field, with the actual refine message buried inside the issue's
// nested `errors`, which parseOrThrow (see validation.ts) does not unwrap.
// `.nullable()` keeps the specific message (e.g. ABSOLUTE_PATH_MESSAGE)
// surfacing directly, since it isn't a union from zod's error-reporting
// perspective.
const nullableWorkspacePath = z
  .string()
  .trim()
  .max(WORKSPACE_PATH_MAX_LENGTH)
  .refine((value) => value.length === 0 || isAbsolutePath(value), ABSOLUTE_PATH_MESSAGE)
  .refine(hasNoControlCharacters, CONTROL_CHARACTER_MESSAGE)
  .transform((value) => (value.length > 0 ? value : null))
  .nullable()
  .optional()

// 投入時に --add-dir で渡す追加の作業ディレクトリ。各要素は workspacePath と
// 同じ形(絶対パス・長さ・制御文字なし)で、空欄は黙って落とす。undefined は
// 据え置き、[] で空にする。重複や workspacePath との重なりは todoRepo.ts が除く。
export const ADDITIONAL_WORKSPACE_PATHS_MAX_COUNT = 10

const additionalWorkspacePaths = z
  .array(
    z
      .string()
      .trim()
      .max(WORKSPACE_PATH_MAX_LENGTH)
      .refine((value) => value.length === 0 || isAbsolutePath(value), ABSOLUTE_PATH_MESSAGE)
      .refine(hasNoControlCharacters, CONTROL_CHARACTER_MESSAGE)
  )
  .transform((paths) => paths.filter((path) => path.length > 0))
  .refine(
    (paths) => paths.length <= ADDITIONAL_WORKSPACE_PATHS_MAX_COUNT,
    `追加の作業ディレクトリは${ADDITIONAL_WORKSPACE_PATHS_MAX_COUNT}個までです`
  )
  .optional()

// A Claude Code model alias (e.g. "opus"), not a free-form string — the
// actual allowlist check (see modelValidation.ts) happens in the route
// handler, where the configured allowedModels list is available; this
// schema only bounds the length and applies the same blank-means-null
// convention as workspacePath above, so a stray empty string from a form
// field clears the model rather than getting rejected or stored verbatim.
const MODEL_MAX_LENGTH = 100

const nullableModel = z
  .union([
    z
      .string()
      .trim()
      .max(MODEL_MAX_LENGTH)
      .transform((value) => (value.length > 0 ? value : null)),
    z.null(),
  ])
  .optional()

// undefined は据え置き、null は期限解除(workspacePath / model と同じ規約)。
const nullableDueDate = z.union([dateString, z.null()]).optional()

// 1日スケジュールに置く予定の開始・終了: "YYYY-MM-DDTHH:MM" のローカル壁時計
// 時刻(タイムゾーン無し、秒無し)。due_date と同じく文字列比較で前後を判定
// できる形に揃えている。<input type="datetime-local"> の値そのもの。
const LOCAL_DATETIME_PATTERN = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/

// zod 4 は regex が落ちた後もこの refine を走らせるので、形が合わないときは
// ここで静かに false を返す(regex 側のメッセージが出る)。
function isRealLocalDateTime(value: string): boolean {
  const match = LOCAL_DATETIME_PATTERN.exec(value)
  if (!match) {
    return false
  }
  const [, date, hour, minute] = match as unknown as [string, string, string, string]
  return isRealCalendarDate(date) && Number(hour) <= 23 && Number(minute) <= 59
}

const localDateTimeString = z
  .string()
  .regex(LOCAL_DATETIME_PATTERN, 'Expected YYYY-MM-DDTHH:MM')
  .refine(isRealLocalDateTime, 'Not a real date and time')

const nullableScheduledAt = z.union([localDateTimeString, z.null()]).optional()

export const SCHEDULE_PAIR_MESSAGE = '予定は開始と終了を一緒に指定してください'
export const SCHEDULE_SAME_DAY_MESSAGE = '予定の開始と終了は同じ日にしてください'
export const SCHEDULE_ORDER_MESSAGE = '予定の終了は開始より後にしてください'

interface ScheduleFields {
  scheduledStart?: string | null
  scheduledEnd?: string | null
}

// 予定は常にペアで扱う: 片方だけの指定(PATCH で片方だけ動かす、作成時に
// 開始だけ入れる)は受け付けない。保存済みの値と突き合わせずにここだけで
// 一貫性を保証できるのは、この「両方同時」の規則があるから。日表示は 1日分
// しか描かないので日付をまたぐ予定も弾く。
function scheduleIssue(data: ScheduleFields): { message: string; path: string[] } | null {
  const start = data.scheduledStart
  const end = data.scheduledEnd
  if (start === undefined && end === undefined) {
    return null
  }
  if (start === undefined || end === undefined || (start === null) !== (end === null)) {
    return { message: SCHEDULE_PAIR_MESSAGE, path: ['scheduledEnd'] }
  }
  if (start === null || end === null) {
    return null
  }
  if (start.slice(0, 10) !== end.slice(0, 10)) {
    return { message: SCHEDULE_SAME_DAY_MESSAGE, path: ['scheduledEnd'] }
  }
  if (end <= start) {
    return { message: SCHEDULE_ORDER_MESSAGE, path: ['scheduledEnd'] }
  }
  return null
}

function withScheduleCheck<T extends z.ZodType<ScheduleFields>>(schema: T): T {
  return schema.superRefine((data, ctx) => {
    const issue = scheduleIssue(data)
    if (issue) {
      ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path })
    }
  }) as unknown as T
}

export const createTodoSchema = withScheduleCheck(
  z.object({
    title: z.string().trim().min(1).max(TITLE_MAX_LENGTH),
    description: todoDescription.optional(),
    milestoneId: z.number().int().positive().nullable().optional(),
    urgency: priorityLevel.optional(),
    importance: priorityLevel.optional(),
    dueDate: nullableDueDate,
    scheduledStart: nullableScheduledAt,
    scheduledEnd: nullableScheduledAt,
    workspacePath: nullableWorkspacePath,
    additionalWorkspacePaths,
    model: nullableModel,
  })
)

export const updateTodoSchema = withScheduleCheck(
  z.object({
    title: z.string().trim().min(1).max(TITLE_MAX_LENGTH).optional(),
    description: todoDescription.optional(),
    milestoneId: z.number().int().positive().nullable().optional(),
    urgency: priorityLevel.optional(),
    importance: priorityLevel.optional(),
    dueDate: nullableDueDate,
    scheduledStart: nullableScheduledAt,
    scheduledEnd: nullableScheduledAt,
    workspacePath: nullableWorkspacePath,
    additionalWorkspacePaths,
    model: nullableModel,
    // herdr / 自分 の明示指定。null で「自動」に戻す。
    dispatchMode: z.enum(['herdr', 'self']).nullable().optional(),
  })
)

export const createMilestoneSchema = z
  .object({
    title: z.string().min(1).max(TITLE_MAX_LENGTH),
    description: z.string().optional(),
    color: colorString.optional(),
    startDate: dateString,
    targetDate: dateString,
    labelId: z.number().int().positive().nullable().optional(),
    urgency: priorityLevel.optional(),
    importance: priorityLevel.optional(),
  })
  .refine(targetOnOrAfterStart, dateOrderIssue())

export const updateMilestoneSchema = z
  .object({
    title: z.string().min(1).max(TITLE_MAX_LENGTH).optional(),
    description: z.string().optional(),
    color: colorString.optional(),
    startDate: dateString.optional(),
    targetDate: dateString.nullable().optional(),
    labelId: z.number().int().positive().nullable().optional(),
    urgency: priorityLevel.optional(),
    importance: priorityLevel.optional(),
  })
  .refine(targetOnOrAfterStart, dateOrderIssue())

const LABEL_NAME_MAX_LENGTH = 50

export const createLabelSchema = z.object({
  name: z.string().trim().min(1).max(LABEL_NAME_MAX_LENGTH),
  color: colorString.optional(),
})

export const updateLabelSchema = z.object({
  name: z.string().trim().min(1).max(LABEL_NAME_MAX_LENGTH).optional(),
  color: colorString.optional(),
})

export const generateReportSchema = z.object({
  weekStart: dateString.optional(),
})

export const weekStartQuerySchema = z.object({
  weekStart: dateString,
})

// GET /api/reports/weekly/stats: 省略時はサーバー側で今週(直近の月曜)。
export const optionalWeekStartQuerySchema = z.object({
  weekStart: dateString.optional(),
})

// 週の目標。空文字は「目標を消す」なので許す。前後の空白は保存前に落とす。
export const GOAL_MAX_LENGTH = 4000
export const saveGoalSchema = z.object({
  weekStart: dateString,
  body: z.string().max(GOAL_MAX_LENGTH, `目標は${GOAL_MAX_LENGTH}文字以内にしてください`),
})

// 「目標を生成」: 週を受けて下書きを返す(weeklyGoalDraftService.ts)。
export const generateGoalSchema = z.object({ weekStart: dateString })

// 「今週終わらせるタスク」の並び(weekQueueService.ts)。
export const queueAddSchema = z.object({
  weekStart: dateString,
  todoId: z.number().int().positive(),
  // herdr に投入する対象か。省略時は Grilled 済みなら true、そうでなければ false。
  dispatch: z.boolean().optional(),
})
export const queueDispatchSchema = z.object({ weekStart: dateString, dispatch: z.boolean() })
export const queueReorderSchema = z.object({
  weekStart: dateString,
  todoIds: z.array(z.number().int().positive()).max(500),
})

// 「整理する」は未保存の入力にも効かせたいので、本文を直接受ける。
export const tidyGoalSchema = z.object({
  body: z.string().trim().min(1, '整理する目標を入力してください').max(GOAL_MAX_LENGTH),
  // 指定されると、その週の「今週終わらせるタスク」の完了状況も確認に使う。
  weekStart: dateString.optional(),
})

// herdr の workspace/tab/pane ID。形式は herdr 側の都合で決まるので
// 中身は見ず、空と極端な長さだけ弾く。paneId だけが必須: tab/workspace は
// herdr のスナップショットから引けるので、指定されたときは照合に使うだけ。
const herdrId = z.string().trim().min(1).max(200)

export const attachSessionSchema = z.object({
  paneId: herdrId,
  tabId: herdrId.optional(),
  workspaceId: herdrId.optional(),
})

export const idParamSchema = z.object({
  id: z.coerce.number().int().positive(),
})

// Bounded before it ever reaches the URL parser or `gh` argv. The shape
// check (github.com, /pull/<n>, …) lives in pullRequestUrl.ts rather than
// here: it has to produce the canonical URL anyway, so duplicating the
// pattern as a zod regex would just be a second place to keep in step.
const PULL_REQUEST_URL_MAX_LENGTH = 500

export const addPullRequestSchema = z.object({
  url: z.string().trim().min(1).max(PULL_REQUEST_URL_MAX_LENGTH),
})

// Nested route params: the todo and the PR link under it. Both are checked
// so a mismatched pair (a real PR id belonging to a different todo) is a
// 404 rather than acting on the wrong record.
export const todoPullRequestParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
  prId: z.coerce.number().int().positive(),
})

// The todo and the attachment under it, checked as a pair for the same
// reason as todoPullRequestParamsSchema above.
export const todoAttachmentParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
  attachmentId: z.coerce.number().int().positive(),
})

// 作業ログ1件の本文。前後の空白は落とし、空は弾く。上限は dispatch の
// prompt と同じ 4000 —— 1件の作業ログがそれより長いなら、それは添付の仕事。
// 同じ数字が public/js/lib/todoComment.js にもあり、UI側は先回りの案内用。
export const COMMENT_BODY_MAX_LENGTH = 4000

export const addCommentSchema = z.object({
  body: z.string().trim().min(1).max(COMMENT_BODY_MAX_LENGTH),
})

// The todo and the comment under it, checked as a pair for the same reason
// as todoPullRequestParamsSchema above.
export const todoCommentParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
  commentId: z.coerce.number().int().positive(),
})

export const dispatchRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(4000).optional(),
  // Overrides (and persists onto the todo) the workspace path for this
  // dispatch. F6: bounded/absolute the same as nullableWorkspacePath above —
  // herdr itself would otherwise fail loudly (502) on an oversized or
  // relative path, when failing fast here with a clear message is cheaper.
  workspacePath: z
    .string()
    .trim()
    .min(1)
    .max(WORKSPACE_PATH_MAX_LENGTH)
    .refine(isAbsolutePath, ABSOLUTE_PATH_MESSAGE)
    .refine(hasNoControlCharacters, CONTROL_CHARACTER_MESSAGE)
    .optional(),
  // Overrides (and persists onto the todo) the Claude Code model for this
  // dispatch. Omitted means "use the todo's already-stored model" (same
  // override-and-persist convention as workspacePath above). Checked against
  // the configured allowlist in dispatchService, not here.
  model: z.string().trim().min(1).max(MODEL_MAX_LENGTH).optional(),
})

const WORKSPACE_NAME_MAX_LENGTH = 100

const workspaceName = z.string().trim().min(1).max(WORKSPACE_NAME_MAX_LENGTH)
// Registered workspaces are an input-assistance list of real directories, so
// (unlike a TODO's own workspacePath, which can be left unset) a path is
// always required — otherwise identical (max length + absolute-path check)
// to nullableWorkspacePath/dispatchRequestSchema's workspacePath above.
const workspacePathAbsolute = z
  .string()
  .trim()
  .min(1)
  .max(WORKSPACE_PATH_MAX_LENGTH)
  .refine(isAbsolutePath, ABSOLUTE_PATH_MESSAGE)

export const createWorkspaceSchema = z.object({
  name: workspaceName,
  path: workspacePathAbsolute,
})

export const updateWorkspaceSchema = z.object({
  name: workspaceName.optional(),
  path: workspacePathAbsolute.optional(),
})

export const updateSettingsSchema = z
  .object({
    uploadDir: z.string().trim().min(1).max(1000).optional(),
    // 範囲は idleRecapService.ts の MIN/MAX と同じ(1分〜24時間)
    idleRecapMinutes: z.number().int().min(1).max(1440).optional(),
    wipLimitEnabled: z.boolean().optional(),
    // 範囲は wipLimitService.ts の MIN/MAX と同じ
    wipLimit: z.number().int().min(1).max(30).optional(),
    // 自動投入(autoRunService.ts)。buffer の範囲は同サービスの MIN/MAX と同じ
    autoRunEnabled: z.boolean().optional(),
    autoRunBuffer: z.number().int().min(0).max(29).optional(),
  })
  .refine((v) => Object.values(v).some((value) => value !== undefined), {
    message: '変更する項目を指定してください',
  })

// スケジュールページが読むカレンダーの予定(1日分)。
export const calendarEventsQuerySchema = z.object({
  date: dateString,
})

// 同期する Google カレンダー。URL の形の検査は calendarSync.ts の
// normalizeIcsUrl(webcal:// の読み替えも要る)に任せ、ここでは長さだけ見る。
const CALENDAR_NAME_MAX_LENGTH = 50
const CALENDAR_URL_MAX_LENGTH = 2000
export const createCalendarSchema = z.object({
  name: z.string().trim().min(1, 'カレンダーの名前を入力してください').max(CALENDAR_NAME_MAX_LENGTH),
  url: z.string().trim().min(1, 'iCal の URL を入力してください').max(CALENDAR_URL_MAX_LENGTH),
  color: colorString.optional(),
})
export const updateCalendarSchema = z
  .object({
    name: z.string().trim().min(1, 'カレンダーの名前を入力してください').max(CALENDAR_NAME_MAX_LENGTH).optional(),
    url: z.string().trim().min(1, 'iCal の URL を入力してください').max(CALENDAR_URL_MAX_LENGTH).optional(),
    color: colorString.optional(),
  })
  .refine((v) => Object.values(v).some((value) => value !== undefined), { message: '変更する項目を指定してください' })

// GitHub Issue の取り込み。repo は "owner/repo" か GitHub の URL——形の検査は
// githubRepo.ts に任せ(どちらにせよ正規化が要る)、ここでは長さだけ見る。
const REPO_SPEC_MAX_LENGTH = 500
const ISSUE_SEARCH_MAX_LENGTH = 200
// 一度に取り込める件数。1件ごとに gh を1回呼ぶので、上限は待ち時間の上限でもある。
export const ISSUE_IMPORT_MAX_COUNT = 50

const repoSpec = z.string().trim().min(1, 'リポジトリを指定してください').max(REPO_SPEC_MAX_LENGTH)

export const listGithubIssuesQuerySchema = z.object({
  repo: repoSpec,
  state: z.enum(['open', 'closed', 'all']).optional(),
  // クエリ文字列なので数値は文字で来る
  limit: z.coerce.number().int().min(1).max(200).optional(),
  search: z.string().trim().max(ISSUE_SEARCH_MAX_LENGTH).optional(),
})

export const importGithubIssuesSchema = z.object({
  repo: repoSpec,
  numbers: z
    .array(z.number().int().positive())
    .min(1, '取り込む Issue を選んでください')
    .max(ISSUE_IMPORT_MAX_COUNT)
    .refine((list) => new Set(list).size === list.length, '同じ Issue が重複しています'),
  // 作成する TODO すべてに付ける値。規約は createTodoSchema と同じ。
  milestoneId: z.number().int().positive().nullable().optional(),
  urgency: priorityLevel.optional(),
  importance: priorityLevel.optional(),
  workspacePath: nullableWorkspacePath,
  model: nullableModel,
})

export const createPromptSnippetSchema = z.object({
  title: z.string().trim().min(1),
  body: z.string().trim().min(1).max(4000),
})

export const updatePromptSnippetSchema = z.object({
  title: z.string().trim().min(1).optional(),
  body: z.string().trim().min(1).max(4000).optional(),
})
