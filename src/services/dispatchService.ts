import type { Database } from 'bun:sqlite'
import { statSync } from 'node:fs'
import { assertPromptTextSupported, splitSlashCommand } from '../herdr/promptArgs'
import { ExecTimeoutError } from '../herdr/exec'
import * as dispatchEventRepo from '../db/dispatchEventRepo'
import * as promptHistoryRepo from '../db/promptHistoryRepo'
import * as workspacePathHistoryRepo from '../db/workspacePathHistoryRepo'
import * as todoRepo from '../db/todoRepo'
import type { CreatedWorkspace, HerdrAgentStatus, HerdrClient } from '../herdr/herdrClient'
import { logger } from '../logger'
import type { Todo } from '../types'
import { BadRequestError, ConflictError, NotFoundError } from './errors'
import { prepareDispatchWorktree, type DispatchWorktree, type WorktreeOptions } from './gitWorktree'
import { herdrWorkspaceLabel } from './herdrWorkspaceLabel'
import { assertAllowedModel, CODEX_MODEL, DEFAULT_ALLOWED_MODELS } from './modelValidation'
import { hasPotetoMode, withPotetoMode } from './pstackSkill'
import { assertWipAvailable } from './wipLimitService'

const DEFAULT_AGENT_READY_TIMEOUT_MS = 15_000
const DEFAULT_POLL_INTERVAL_MS = 500
// agent_status === 'idle' means herdr has detected the claude process, not
// that its TUI can accept input yet (it may still be showing a splash
// screen). Without this extra wait, text sent immediately after idle is
// detected gets swallowed by the still-initializing TUI.
const DEFAULT_SETTLE_MS = 1500
const DEFAULT_DELIVERY_CONFIRM_TIMEOUT_MS = 10_000

// エージェントを起動してプロンプトを渡すまでの待ち時間まわり。dispatch と
// Grill(grillService.ts)の両方が同じ手順でセッションを立ち上げるので共有する。
export interface AgentLaunchOptions {
  readonly agentReadyTimeoutMs?: number
  readonly pollIntervalMs?: number
  readonly sleep?: (ms: number) => Promise<void>
  /** Extra wait after agent_status becomes 'idle', before typing anything. */
  readonly settleMs?: number
  /** How long to poll for delivery confirmation (see isDeliveryConfirmed)
   * after sending, before giving up on confirming delivery. */
  readonly deliveryConfirmTimeoutMs?: number
  /** Claude Code が初めて開くフォルダで出す「Is this a project you trust?」
   * の確認を自動で承認する(agent_status が idle になる前に 'blocked' で止まり、
   * pane にそのダイアログが見えているときだけ)。dot-connect 自身が所有する
   * ディレクトリ(skillSessionService.ts の notesDir)で使うためのもので、
   * ユーザーが選んだ作業ディレクトリへの投入では使わない。 */
  readonly acceptTrustDialog?: boolean
  /** 先頭のスラッシュコマンドを本文と分け、入力欄に打ち込んでから本文を送る
   * (deliverTaskPrompt 参照)。Claude Code に渡すときに指定する。 */
  readonly typeSlashCommand?: boolean
}

export interface DispatchOptions extends AgentLaunchOptions {
  readonly claudeBin: string
  /** Launched instead of claudeBin when the resolved model is "codex".
   * Defaults to 'codex'. */
  readonly codexBin?: string
  /** Custom task text to send instead of the todo's title. Recorded to
   * prompt_history once the dispatch fully succeeds (never on rollback). */
  readonly promptBody?: string
  /** Overrides the todo's stored workspacePath for this dispatch, and
   * persists the override onto the todo (so it becomes the default for the
   * next dispatch too). Omit to use the todo's already-stored path. */
  readonly workspacePath?: string
  /** Overrides the todo's stored model for this dispatch, and persists the
   * override onto the todo (same convention as workspacePath above). Omit
   * to use the todo's already-stored model (null means claude's default —
   * no --model flag). Validated against allowedModels before use. */
  readonly model?: string
  /** Claude Code model aliases this dispatch may launch with — see
   * modelValidation.ts. Defaults to DEFAULT_ALLOWED_MODELS; callers should
   * normally pass the server's configured (and possibly
   * DOT_CONNECT_ALLOWED_MODELS-extended) list instead of relying on that
   * default. */
  readonly allowedModels?: readonly string[]
  /** Claude Code の設定ディレクトリ。ここと作業ディレクトリの設定で pstack が
   * 使えると分かれば、依頼文を /pstack:poteto-mode で始める。省略時は付けない。 */
  readonly claudeConfigDir?: string
  /** 作業ディレクトリ(追加の作業ディレクトリも)が git リポジトリなら、専用の
   * worktree で起動する(gitWorktree.ts)。省略時は各ディレクトリをそのまま使う。 */
  readonly worktree?: WorktreeOptions
}

/** A dispatched Todo, plus whether the task prompt was confirmed delivered
 * to the claude TUI. `false` does not mean the dispatch failed — claude is
 * running and the workspace is usable — only that we could not confirm it
 * picked up the prompt. Callers (the API layer) should
 * surface this to the user as a "please check the session" warning. */
export interface DispatchResult extends Todo {
  readonly promptDelivered: boolean
}

export function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const PLACEHOLDER_PATTERN = /\{\{\s*([a-zA-Z_]+)\s*\}\}/g
// Generous but finite: a custom prompt can reference {{title}}/
// {{description}} many times, so the *expanded* result — not just the
// template — needs its own cap independent of title/description's own
// (much smaller) length limits, or a pathological template could still
// amplify into a huge `submitPrompt` argument.
const MAX_TASK_PROMPT_LENGTH = 8000

// Single-pass substitution: String.replace scans the ORIGINAL template once
// and inserts each match's replacement verbatim into the output — it never
// re-scans a replacement's own text for further matches. That matters for
// symmetry: {{description}} appearing literally inside the title (or
// {{title}} inside the description) must not get a second, unintended
// substitution. A lookup + replacer function (not a replacement string) also
// means a literal "$1"/"$&" etc. in the title/description can't be
// misinterpreted as a String.replace pattern. Unknown {{keys}} are left as-is
// — checked via hasOwnProperty rather than `lookup[key] ?? match`, since the
// latter also resolves Object.prototype-inherited keys like {{constructor}}/
// {{toString}}/{{__proto__}} to native function/object source text.
function substitutePlaceholders(template: string, todo: Todo): string {
  const lookup: Record<string, string> = { title: todo.title, description: todo.description }
  return template.replace(PLACEHOLDER_PATTERN, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(lookup, key) ? lookup[key]! : match
  )
}

// What a dispatch without a custom prompt sends: the title, then the
// description (when there is one) after a blank line. The dialog prefills
// the same text (public/js/lib/promptText.js defaultPromptText).
function defaultTaskPrompt(todo: Todo): string {
  const description = todo.description.trim()
  return description ? `${todo.title}\n\n${description}` : todo.title
}

function assertTaskPromptSendable(prompt: string): void {
  if (prompt.length > MAX_TASK_PROMPT_LENGTH) {
    throw new BadRequestError('プロンプトが長すぎます')
  }
  assertPromptTextSupported(prompt)
  // 分けて送る場合は本文だけが引数になるので、そちらも確かめる。
  const split = splitSlashCommand(prompt)
  if (split !== null) assertPromptTextSupported(split.body)
}

function buildTaskPrompt(todo: Todo, promptBody: string | undefined, potetoMode: boolean): string {
  // A custom prompt gets {{title}}/{{description}} substitution; the default
  // prompt is already the literal title/description, nothing to substitute.
  const rawBody = promptBody !== undefined ? substitutePlaceholders(promptBody, todo) : defaultTaskPrompt(todo)
  const prompt = potetoMode ? withPotetoMode(rawBody) : rawBody
  assertTaskPromptSendable(prompt)
  return prompt
}

// 追加の作業ディレクトリを worktree に置き換えたとき、依頼文に書かれた元の
// パスのまま作業しないよう対応表を末尾に足す(先頭のスラッシュコマンドは
// 先頭のまま)。履歴(prompt_history)には残さない。
function withDirectoryMap(prompt: string, originals: readonly string[], cwds: readonly string[]): string {
  const lines = originals.map((original, i) => `- ${original} → ${cwds[i]}`)
  return `${prompt}\n\n## 作業ディレクトリ\n依頼文に左側のパスが書かれていても、右側のパスで作業してください。\n${lines.join('\n')}`
}

function ensureDispatchable(todo: Todo | null, todoId: number): Todo {
  if (todo === null) {
    throw new NotFoundError(`Todo ${todoId} not found`)
  }
  if (todo.sessionState === 'working') {
    throw new ConflictError(`Todo ${todoId} is already dispatched and running`)
  }
  // Grill のセッションも todo の herdr セッションとして記録されるが、Grill を
  // 終えずに投入すると一時ディレクトリと GRILLED.md が宙に浮く。
  if (todo.grillDir !== null) {
    throw new ConflictError('Grill 中のため投入できません。先に Grilled を押して内容を確定してください')
  }
  return todo
}

// A dispatch-time workspacePath override takes priority over whatever is
// already stored on the todo, so a todo can be created without one and get
// its workspace assigned only when actually dispatched. Neither present is
// still the same hard failure as before.
function resolveWorkspacePath(todo: Todo, override: string | undefined): string {
  const path = override ?? todo.workspacePath
  if (path === null || path === undefined) {
    throw new BadRequestError('workspacePath を設定してください')
  }
  return path
}

// --add-dir に渡したディレクトリがまだ信頼されていないときのダイアログ。
// 自動では承認しない(ユーザーが選んだディレクトリなので)。止まったまま
// idle にならなければ、直し方を添えて失敗させる。
const ADD_DIR_DIALOG_PATTERN = /Adding a new directory[\s\S]*Yes, add it/
const ADD_DIR_UNTRUSTED_MESSAGE =
  '追加の作業ディレクトリが Claude Code でまだ信頼されていないため、確認ダイアログで止まりました。' +
  'そのディレクトリで一度 claude を起動して信頼してから、もう一度投入してください'

async function agentNotIdleError(herdr: HerdrClient, paneId: string, agentName: string): Promise<ConflictError> {
  let text = ''
  try {
    text = await herdr.readPane(paneId)
  } catch (err) {
    logger.warn('Could not read the pane of an agent that never became idle', { paneId, message: String(err) })
  }
  if (ADD_DIR_DIALOG_PATTERN.test(text)) return new ConflictError(ADD_DIR_UNTRUSTED_MESSAGE)
  return new ConflictError(`${agentName} の起動を確認できませんでした`)
}

// Claude Code の信頼確認ダイアログ(実機で確認した文言):
//   Quick safety check: Is this a project you created or one you trust? ...
//   ❯ No, exit
//     Yes, I trust this folder
// 既定で「No, exit」が選ばれているので、Down で「Yes」に移してから Enter。
// 承認済みのフォルダ(とその配下)では二度と出ない。
const TRUST_DIALOG_PATTERN = /Yes, I trust this folder/
const TRUST_YES_SELECTED_PATTERN = /❯\s*Yes, I trust this folder/

// 'blocked' の pane に信頼確認が見えていれば承認して true。そうでなければ
// (別のダイアログ、または読めなかった)何もせず false。
async function acceptTrustDialogIfShown(herdr: HerdrClient, paneId: string): Promise<boolean> {
  let text: string
  try {
    text = await herdr.readPane(paneId)
  } catch (err) {
    logger.warn('Could not read the pane to check for a trust dialog', { paneId, message: String(err) })
    return false
  }
  if (!TRUST_DIALOG_PATTERN.test(text)) return false
  logger.info('Accepting the Claude Code trust dialog', { paneId })
  if (TRUST_YES_SELECTED_PATTERN.test(text)) {
    await herdr.sendKeys(paneId, 'Enter')
  } else {
    await herdr.sendKeys(paneId, 'Down', 'Enter')
  }
  return true
}

// herdr's own `agent wait`/`wait agent-status` CLI fails immediately with
// agent_not_found right after starting claude (herdr hasn't detected/attached
// the agent yet), so it can't be used to wait for readiness here. Instead,
// poll `herdr.snapshot()` directly until the pane's agentStatus is 'idle'.
async function waitForAgentIdle(
  herdr: HerdrClient,
  paneId: string,
  timeoutMs: number,
  pollIntervalMs: number,
  sleep: (ms: number) => Promise<void>,
  agentName: string,
  acceptTrustDialog: boolean
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  // 一度だけ: 承認しても idle にならないなら、別の何かで止まっている。
  let trustHandled = !acceptTrustDialog
  for (;;) {
    const snapshot = await herdr.snapshot()
    const pane = snapshot.panes.find((p) => p.paneId === paneId)
    if (pane?.agentStatus === 'idle') {
      return
    }
    if (!trustHandled && pane?.agentStatus === 'blocked') {
      trustHandled = await acceptTrustDialogIfShown(herdr, paneId)
    }
    if (Date.now() >= deadline) {
      throw await agentNotIdleError(herdr, paneId, agentName)
    }
    await sleep(pollIntervalMs)
  }
}

// 'working' means claude started processing the prompt — the clearest
// signal it was received. 'blocked' (a permission dialog) and 'done' (a
// short task that finished inside the poll window) can *only* be reached
// after the pane received the prompt too, so both also count as delivered
// (F48: treating them as "not confirmed" made deliverTaskPrompt retype the
// prompt into an open permission dialog, or dispatch the same task twice).
function isDeliveryConfirmed(status: HerdrAgentStatus | undefined): boolean {
  return status === 'working' || status === 'blocked' || status === 'done'
}

// Polls snapshot() for a status that answers "did claude receive the
// prompt?" — returning as soon as that's confirmed (see
// isDeliveryConfirmed) or the timeout elapses, whichever comes first.
// Unlike waitForAgentIdle, timing out here is not a hard failure (claude is
// running either way). An uncertain result never triggers another submission.
async function pollAgentStatus(
  herdr: HerdrClient,
  paneId: string,
  timeoutMs: number,
  pollIntervalMs: number,
  sleep: (ms: number) => Promise<void>
): Promise<HerdrAgentStatus | undefined> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const snapshot = await herdr.snapshot()
    const status = snapshot.panes.find((p) => p.paneId === paneId)?.agentStatus
    if (isDeliveryConfirmed(status) || Date.now() >= deadline) {
      return status
    }
    await sleep(pollIntervalMs)
  }
}

// `agent prompt` は本文を貼り付けて送る。Claude Code は長い貼り付けを
// <pasted_content> にまとめるので、先頭の /コマンド がコマンドと認識されない
// (2.1.333 で確認)。コマンド名だけは先に打ち込む。末尾の空白で補完メニューが
// 閉じ、続く貼り付けがコマンドの引数になる。
async function submitTaskPrompt(
  herdr: HerdrClient,
  paneId: string,
  taskPrompt: string,
  typeSlashCommand: boolean
): Promise<void> {
  const split = typeSlashCommand ? splitSlashCommand(taskPrompt) : null
  if (split === null) {
    await herdr.submitPrompt(paneId, taskPrompt)
    return
  }
  await herdr.sendText(paneId, `${split.command} `)
  await herdr.submitPrompt(paneId, split.body)
}

// Herdr owns paste + submission. Never retype or send an extra Enter: a
// delayed status update or pane echo cannot prove submission did not happen.
async function deliverTaskPrompt(
  herdr: HerdrClient,
  paneId: string,
  taskPrompt: string,
  todoId: number,
  options: AgentLaunchOptions
): Promise<boolean> {
  try {
    await submitTaskPrompt(herdr, paneId, taskPrompt, options.typeSlashCommand ?? false)
  } catch (err) {
    // A killed client may already have handed the request to Herdr. Keep the
    // session for inspection instead of inviting a duplicate manual dispatch.
    if (!(err instanceof ExecTimeoutError)) throw err
    logger.warn('Prompt submission timed out; check the session before retrying', { todoId, paneId })
    return false
  }
  try {
    const status = await pollAgentStatus(
      herdr, paneId,
      options.deliveryConfirmTimeoutMs ?? DEFAULT_DELIVERY_CONFIRM_TIMEOUT_MS,
      options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
      options.sleep ?? defaultSleep
    )
    if (isDeliveryConfirmed(status)) return true
  } catch (err) {
    logger.warn('Could not confirm submitted prompt', { todoId, paneId, message: String(err) })
  }
  logger.warn('Prompt delivery unconfirmed; check the session before retrying', { todoId, paneId })
  return false
}

// command を pane で起動し、入力を受け付けられる(idle + settle)ところまで待つ。
// agentName はタイムアウト時のメッセージにだけ使う。todoId はログ用で、TODO に
// 属さないセッション(skillSessionService.ts)は null を渡す。
export async function startAgentInPane(
  herdr: HerdrClient,
  workspace: CreatedWorkspace,
  command: string,
  agentName: string,
  todoId: number | null,
  options: AgentLaunchOptions
): Promise<void> {
  logger.info('Starting agent in pane', {
    todoId,
    workspaceId: workspace.workspaceId,
    paneId: workspace.paneId,
    command,
  })
  await herdr.runInPane(workspace.paneId, command)

  logger.info('Waiting for the agent to become idle', { todoId, paneId: workspace.paneId })
  await waitForAgentIdle(
    herdr,
    workspace.paneId,
    options.agentReadyTimeoutMs ?? DEFAULT_AGENT_READY_TIMEOUT_MS,
    options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
    options.sleep ?? defaultSleep,
    agentName,
    options.acceptTrustDialog ?? false
  )

  // idle is necessary but not sufficient: the TUI may still be initializing
  // and unable to accept input the instant herdr detects the agent.
  await (options.sleep ?? defaultSleep)(options.settleMs ?? DEFAULT_SETTLE_MS)
}

// startAgentInPane のあと prompt を渡す。戻り値は deliverTaskPrompt と同じ
// 「受け取ったと確認できたか」。
export async function launchAgentSession(
  herdr: HerdrClient,
  workspace: CreatedWorkspace,
  command: string,
  agentName: string,
  prompt: string,
  todoId: number,
  options: AgentLaunchOptions
): Promise<boolean> {
  await startAgentInPane(herdr, workspace, command, agentName, todoId, options)
  return deliverTaskPrompt(herdr, workspace.paneId, prompt, todoId, options)
}

// Best-effort: closes the herdr workspace we just created and clears the
// todo's dispatch info so a failed dispatch doesn't leave the DB pointing at
// an orphaned (or now-closed) workspace.
export async function rollbackDispatch(
  db: Database,
  herdr: HerdrClient,
  todoId: number,
  workspaceId: string,
  cause: unknown
): Promise<void> {
  logger.warn('Rolling back dispatch after failure', {
    todoId,
    workspaceId,
    message: cause instanceof Error ? cause.message : String(cause),
  })
  try {
    await herdr.closeWorkspace(workspaceId)
  } catch (closeErr) {
    logger.error('Failed to roll back herdr workspace after a failed dispatch', {
      todoId,
      workspaceId,
      message: closeErr instanceof Error ? closeErr.message : String(closeErr),
    })
  }
  todoRepo.clearDispatch(db, todoId)
}

export async function createLoggedWorkspace(
  herdr: HerdrClient,
  todoId: number,
  label: string,
  cwd: string
): Promise<CreatedWorkspace> {
  logger.info('Creating herdr workspace for dispatch', { todoId, label, cwd })
  const workspace = await herdr.createWorkspace({ cwd, label })
  logger.info('Created herdr workspace', {
    todoId,
    workspaceId: workspace.workspaceId,
    tabId: workspace.tabId,
    paneId: workspace.paneId,
  })
  return workspace
}

// Resolved (and, if the caller passed an override, persisted) before any
// herdr call. Persisting happens even though a later step (prompt length,
// workspace creation, claude startup) might still fail: the user-supplied
// path is deliberately NOT rolled back on failure — it becomes the default
// for the next dispatch attempt regardless of how this one goes.
function resolveAndPersistWorkspacePath(db: Database, todo: Todo, todoId: number, override?: string): string {
  const workspacePath = resolveWorkspacePath(todo, override)
  if (override !== undefined) {
    todoRepo.update(db, todoId, { workspacePath: override })
  }
  return workspacePath
}

// Same override-and-persist shape as resolveAndPersistWorkspacePath, but
// unlike a workspace path, no model at all (null) is a valid, common case —
// it just means "launch claude with its own default model", so there is no
// resolveModel equivalent that throws on "neither present". The allowlist
// check runs on the EFFECTIVE value (override, or whatever was already
// stored on the todo) rather than only on a fresh override: a todo's stored
// model could otherwise predate a since-narrowed DOT_CONNECT_ALLOWED_MODELS
// and reach buildAgentCommand unvalidated.
function resolveAndPersistModel(
  db: Database,
  todo: Todo,
  todoId: number,
  override: string | undefined,
  allowedModels: readonly string[]
): string | null {
  const model = override ?? todo.model
  if (model !== null) {
    assertAllowedModel(model, allowedModels)
  }
  if (override !== undefined) {
    todoRepo.update(db, todoId, { model: override })
  }
  return model
}

// 追加の作業ディレクトリは --add-dir で渡すので、無いディレクトリは herdr を
// 呼ぶ前に止める(エージェント側の扱いに任せない)。
function assertDirectoriesExist(paths: readonly string[]): void {
  for (const path of paths) {
    if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
      throw new BadRequestError(`追加の作業ディレクトリが見つかりません: ${path}`)
    }
  }
}

interface PreparedDirectories {
  /** 渡した順の、実際に使うディレクトリ(worktree か元のまま)。 */
  readonly cwds: readonly string[]
  /** worktree を1つでも作った(または再利用した)か。 */
  readonly usedWorktree: boolean
  /** 今回作った worktree を新しい順に片付ける。例外は投げない。 */
  discard(): Promise<void>
}

// 1つずつ順に用意する: 同じリポジトリの2つ目以降は、1つ目が作った worktree
// を再利用する(gitWorktree.ts)。途中で失敗したら、それまでに作った分を片付ける。
async function prepareDirectories(
  options: WorktreeOptions | undefined,
  paths: readonly string[],
  todoId: number
): Promise<PreparedDirectories> {
  const worktrees: DispatchWorktree[] = []
  const discard = async () => {
    for (const worktree of [...worktrees].reverse()) await worktree.discard()
  }
  const cwds: string[] = []
  try {
    for (const path of paths) {
      const worktree = options ? await prepareDispatchWorktree(options, path, todoId) : null
      if (worktree !== null) worktrees.push(worktree)
      cwds.push(worktree?.cwd ?? path)
    }
  } catch (err) {
    await discard()
    throw err
  }
  return { cwds, usedWorktree: worktrees.length > 0, discard }
}

// herdr はコマンド行を生きたシェルに打ち込む(runInPane)ので、パスは必ず
// POSIX の単一引用符で囲む。中の ' は '\'' に置き換える。
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

// Model values only ever reach here after assertAllowedModel has checked
// them against the configured allowlist (see resolveAndPersistModel) — and
// every entry in that allowlist is itself shape-checked as a plain
// identifier by modelValidation.ts's ALLOWED_MODEL_ENTRY_PATTERN (F1: an
// allowlist entry sourced from DOT_CONNECT_ALLOWED_MODELS is operator config,
// not compiled-in, so it needs that check too — an exact-match allowlist
// hit alone doesn't rule out metacharacters if the list itself could contain
// them). That combination is what makes it safe to interpolate a model value
// directly into a command line that herdr types into a live terminal pane
// (runInPane; see HerdrClient's own doc comment on why that command text is
// NOT shell-argv-safe the way exec()'s array arguments are).
// CODEX_MODEL is the one exception to "model becomes --model": it swaps the
// binary itself, launching Codex with its own configured default model.
// addDirs は最後に付ける。Claude Code の --add-dir は可変長(続く引数を全部
// 取る)、Codex の --add-dir は1つずつ(codex 0.160 の --help で確認)。
export function buildAgentCommand(
  options: Pick<DispatchOptions, 'claudeBin' | 'codexBin'>,
  model: string | null,
  addDirs: readonly string[] = []
): string {
  const quoted = addDirs.map(shellQuote)
  if (model === CODEX_MODEL) {
    const codex = options.codexBin ?? CODEX_MODEL
    return [codex, ...quoted.map((dir) => `--add-dir ${dir}`)].join(' ')
  }
  const claude = model === null ? options.claudeBin : `${options.claudeBin} --model ${model}`
  return quoted.length > 0 ? `${claude} --add-dir ${quoted.join(' ')}` : claude
}

async function dispatchTodoOnce(
  db: Database,
  herdr: HerdrClient,
  todoId: number,
  options: DispatchOptions
): Promise<DispatchResult> {
  const todo = ensureDispatchable(todoRepo.getById(db, todoId), todoId)
  const workspacePath = resolveAndPersistWorkspacePath(db, todo, todoId, options.workspacePath)
  const model = resolveAndPersistModel(
    db,
    todo,
    todoId,
    options.model,
    options.allowedModels ?? DEFAULT_ALLOWED_MODELS
  )

  // Built (and length-validated) before any herdr call: an oversized
  // placeholder expansion must fail loudly with no workspace ever created,
  // not after one's already been spun up.
  const potetoMode =
    model !== CODEX_MODEL &&
    options.claudeConfigDir !== undefined &&
    hasPotetoMode(options.claudeConfigDir, workspacePath)
  const taskPrompt = buildTaskPrompt(todo, options.promptBody, potetoMode)
  // 作業ディレクトリを上書きした場合も、整え直した保存値(todoRepo.ts)を読む。
  const additionalPaths = todoRepo.getById(db, todoId)?.additionalWorkspacePaths ?? []
  assertDirectoriesExist(additionalPaths)

  await herdr.assertDispatchCompatible?.()
  const originals = [workspacePath, ...additionalPaths]
  const directories = await prepareDirectories(options.worktree, originals, todoId)
  const [cwd = workspacePath, ...addDirs] = directories.cwds
  let finalPrompt = taskPrompt
  let workspace: CreatedWorkspace
  try {
    if (additionalPaths.length > 0 && directories.usedWorktree) {
      finalPrompt = withDirectoryMap(taskPrompt, originals, directories.cwds)
      assertTaskPromptSendable(finalPrompt)
    }
    workspace = await createLoggedWorkspace(herdr, todoId, herdrWorkspaceLabel(todo), cwd)
  } catch (err) {
    await directories.discard()
    throw err
  }

  // Record the new session immediately: if a later step fails we can both
  // detect (session_state) and roll back (herdrWorkspaceId) the workspace we
  // just created, instead of silently orphaning it.
  todoRepo.markDispatched(db, todoId, {
    herdrWorkspaceId: workspace.workspaceId,
    herdrTabId: workspace.tabId,
    herdrPaneId: workspace.paneId,
  })

  // A thrown error here (workspace creation already succeeded, but claude
  // failed to start, or never reached idle) still rolls back: the
  // workspace/pane is unusable. Delivery merely being unconfirmed after a
  // submission is NOT thrown — see deliverTaskPrompt — because claude itself is
  // running fine and rolling back would just discard a usable session.
  let promptDelivered: boolean
  try {
    promptDelivered = await launchAgentSession(
      herdr,
      workspace,
      buildAgentCommand(options, model, addDirs),
      model === CODEX_MODEL ? 'Codex' : 'Claude Code',
      finalPrompt,
      todoId,
      { ...options, typeSlashCommand: model !== CODEX_MODEL }
    )
  } catch (err) {
    await rollbackDispatch(db, herdr, todoId, workspace.workspaceId, err)
    await directories.discard()
    throw err
  }

  dispatchEventRepo.recordDispatch(db, todoId)
  if (options.promptBody !== undefined) {
    promptHistoryRepo.recordUse(db, options.promptBody)
  }
  // Recorded here, on the success path only, for the same reason the prompt
  // is: this is a path herdr actually ran in, not merely one that was typed
  // into a form. workspacePath is already resolved (override applied) and
  // guaranteed non-empty by resolveWorkspacePath above.
  for (const path of originals) workspacePathHistoryRepo.recordUse(db, path)

  const dispatched = todoRepo.getById(db, todoId)
  if (!dispatched) {
    throw new Error(`Failed to load todo ${todoId} after dispatch`)
  }
  return { ...dispatched, promptDelivered }
}

// Serialize each TODO before the first await (workspace creation). The stored
// working state alone cannot reject two requests racing to create a workspace.
const inFlightDispatches = new WeakMap<Database, Set<number>>()

// dispatch と Grill は同じ枠を取り合う: どちらも todo の herdr セッションを
// 作るので、同じ todo への同時実行も、WIP 上限のすり抜けも同様に防ぐ。
export async function withDispatchSlot<T>(db: Database, todoId: number, fn: () => Promise<T>): Promise<T> {
  let pending = inFlightDispatches.get(db)
  if (!pending) {
    pending = new Set<number>()
    inFlightDispatches.set(db, pending)
  }
  if (pending.has(todoId)) throw new ConflictError(`Todo ${todoId} dispatch is already in progress`)
  // Checked synchronously together with pending.add: in-flight dispatches
  // occupy a WIP slot before their session is ever recorded in the DB.
  assertWipAvailable(db, todoId, pending)
  pending.add(todoId)
  try {
    return await fn()
  } finally {
    pending.delete(todoId)
  }
}

export async function dispatchTodo(
  db: Database, herdr: HerdrClient, todoId: number, options: DispatchOptions
): Promise<DispatchResult> {
  return withDispatchSlot(db, todoId, () => dispatchTodoOnce(db, herdr, todoId, options))
}
