import { ConflictError } from '../services/errors'
import type { ExecFn } from './exec'
import { assertPromptTextSupported } from './promptArgs'
import { SNAPSHOT_SCRIPT } from './snapshotScript'

// dot-connect の言葉と Rex の言葉の対応:
//   workspace = Rex の session / tab = window / pane = block(端末)
// ID は "session:…" "window:…" "block:…" の完全な形で持つ。Rex は完全な ID なら
// どのセッションにあるかを自分で引くので、-s を添える必要がない。

export type RexAgentStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown'

export interface RexPane {
  readonly paneId: string
  readonly tabId: string
  readonly workspaceId: string
  /** 'unknown' はエージェントが動いていない端末。 */
  readonly agentStatus: RexAgentStatus
  /** エージェントは動いているが、状態を報告していない。agentStatus は安全側の
   * 'working' になっているだけで、実際に作業中かは分からない。 */
  readonly statusUnreported?: boolean
}

export interface RexSnapshot {
  readonly panes: RexPane[]
}

export interface CreateWorkspaceParams {
  readonly cwd: string
  readonly label: string
  /** 指定すると、key で始まるラベルのセッションにタブを足す。無ければ label の
   * セッションを作る。 */
  readonly group?: { readonly key: string; readonly label: string }
}

export interface CreatedWorkspace {
  readonly workspaceId: string
  readonly tabId: string
  readonly paneId: string
}

export interface RexClient {
  assertDispatchCompatible?(): Promise<void>
  snapshot(): Promise<RexSnapshot>
  createWorkspace(params: CreateWorkspaceParams): Promise<CreatedWorkspace>
  // Types a command line into the pane's shell and runs it.
  runInPane(paneId: string, command: string): Promise<void>
  // Submits text, including Enter, once. Callers must not send Enter again.
  submitPrompt(paneId: string, text: string): Promise<void>
  // Sends one or more key presses (e.g. 'enter') with no text.
  sendKeys(paneId: string, ...keys: string[]): Promise<void>
  // Types literal text into the pane WITHOUT Enter: the text is left sitting
  // in the agent's input for the user to finish and submit themselves.
  sendText(paneId: string, text: string): Promise<void>
  // Reads the pane's text content.
  readPane(paneId: string): Promise<string>
  // Rex.app を前に出し、そのセッションのタブを表示する。
  focusSession(target: Pick<CreatedWorkspace, 'workspaceId' | 'tabId'>): Promise<void>
  // tabId を渡すと、ほかのタブがあるセッションではそのタブだけを閉じる。
  closeWorkspace(workspaceId: string, tabId?: string): Promise<void>
}

export interface RexClientOptions {
  readonly timeoutMs?: number
  readonly assertDispatchCompatible?: () => Promise<void>
  readonly sleep?: (ms: number) => Promise<void>
}

const DEFAULT_REX_TIMEOUT_MS = 10_000
const APP_CONNECT_ATTEMPTS = 20
const APP_CONNECT_INTERVAL_MS = 250

export const REMOTE_CONTROL_MESSAGE =
  'Rex は前に出しましたが、表示するセッションを切り替えられませんでした。' +
  'Rex の設定 > General > Client Info の「Remote Control」をオンにしてください'

// Raised for any failure talking to the rex CLI itself (non-zero exit or
// unparseable output) — distinct from application errors
// (NotFoundError/ConflictError/etc.) so the API layer can surface a specific
// "Rex failed" message instead of an opaque 500.
export class RexCommandError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RexCommandError'
  }
}

interface RawProcess {
  pid?: number
  name?: string
  path?: string
  invoked_path?: string
  argv0?: string
}

interface RawRecord {
  id?: string
  state: string
  owner?: { pid: number } | null
}

interface RawPane {
  session_id: string
  window_id: string
  block_id: string
  // Lua の空テーブルは JSON で {} になりうる。
  records?: RawRecord[] | Record<string, never> | null
  foreground?: RawProcess | null
  ancestors?: RawProcess[] | Record<string, never> | null
}

function asArray<T>(value: T[] | Record<string, never> | null | undefined): T[] {
  return Array.isArray(value) ? value : []
}

// Claude Code のネイティブ版はプロセス名がバージョン番号になることがある
// (".../claude/versions/2.1.x")ので、パスの途中にある名前も見る。
const AGENT_NAME_PATTERN = /(^|\/)(claude|codex)(\/|$)/

function isAgentProcess(process: RawProcess): boolean {
  return [process.name, process.argv0, process.path, process.invoked_path].some(
    (value) => value !== undefined && AGENT_NAME_PATTERN.test(value)
  )
}

const REPORTED_STATUS: Record<string, RexAgentStatus> = {
  idle: 'idle',
  working: 'working',
  blocked: 'blocked',
  done: 'done',
}

// エージェントが OSC 7501 で報告した状態を読む。'done' の記録はプロセスが
// 終わっても残る仕様なので、エージェントがまだ動いていることを別に確かめる。
// サブエージェントなどの子の記録(id つき)は見ない。
function agentStatusOf(raw: RawPane): Pick<RexPane, 'agentStatus' | 'statusUnreported'> {
  const root = asArray(raw.records).find((record) => !record.id)
  const processes = [...(raw.foreground ? [raw.foreground] : []), ...asArray(raw.ancestors)]
  const ownerPid = root?.owner?.pid
  const running = processes.some((p) => isAgentProcess(p) || (ownerPid !== undefined && p.pid === ownerPid))
  if (!running) return { agentStatus: 'unknown' }
  // 報告が無い、を 'idle' とみなすと、完了時に作業中の端末を閉じてしまう。
  if (root === undefined) return { agentStatus: 'working', statusUnreported: true }
  // 'error' や知らない状態は、人が見るべきものとして扱う(閉じる側に倒さない)。
  return { agentStatus: REPORTED_STATUS[root.state] ?? 'blocked' }
}

interface RawClient {
  client_id: string
  info?: { kind?: string; platform?: string }
}

export function createRexClient(exec: ExecFn, rexBin: string, options: RexClientOptions = {}): RexClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_REX_TIMEOUT_MS
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

  async function run(args: string[]): Promise<string> {
    const { stdout, stderr, exitCode } = await exec([rexBin, ...args], { timeoutMs })
    if (exitCode !== 0) {
      // 引数には依頼文やスクリプト全体が入るので、サブコマンドだけ載せる。
      const name = args.filter((arg) => !arg.startsWith('-')).slice(0, 2).join(' ').split('\n')[0]
      throw new RexCommandError(`rex ${name} (exit ${exitCode}): ${(stderr || stdout).trim()}`)
    }
    return stdout
  }

  async function runJson<T>(args: string[]): Promise<T> {
    const stdout = await run(args)
    try {
      return JSON.parse(stdout) as T
    } catch {
      throw new RexCommandError(`rex ${args[0]} returned non-JSON output: ${stdout.slice(0, 200)}`)
    }
  }

  async function findApp(): Promise<string | null> {
    const { clients } = await runJson<{ clients?: RawClient[] }>(['client', 'ls', '--json'])
    return clients?.find((c) => c.info?.kind === 'app' && c.info.platform === 'macos')?.client_id ?? null
  }

  // 同じグループの投入が重なっても、セッションを2つ作らないように直列にする。
  let groupQueue: Promise<unknown> = Promise.resolve()

  async function createSession(label: string, cwd: string, tabLabel?: string): Promise<CreatedWorkspace> {
    const created = await runJson<{
      session_id?: string
      initial_windows?: { window_id: string; block_ids: string[] }[]
    }>(['new', label, '--cwd', cwd, ...(tabLabel === undefined ? [] : ['--window', tabLabel]), '--json'])
    const window = created.initial_windows?.[0]
    const paneId = window?.block_ids[0]
    if (!created.session_id || !window || !paneId) throw new RexCommandError('rex new returned no session')
    return { workspaceId: created.session_id, tabId: window.window_id, paneId }
  }

  async function createInGroup(
    group: NonNullable<CreateWorkspaceParams['group']>,
    label: string,
    cwd: string
  ): Promise<CreatedWorkspace> {
    const { sessions } = await runJson<{ sessions?: { session_id: string; label?: string }[] }>(['ls', '--json'])
    const found = sessions?.find((s) => s.label?.startsWith(group.key))
    if (!found) return createSession(group.label, cwd, label)
    const created = await runJson<{ window_id?: string; block_ids?: string[] }>([
      // --focus=false: いま見ているタブを勝手に切り替えない。
      'window', 'new', label, '-s', found.session_id, '--cwd', cwd, '--focus=false', '--json',
    ])
    const paneId = created.block_ids?.[0]
    if (!created.window_id || !paneId) throw new RexCommandError('rex window new returned no window')
    return { workspaceId: found.session_id, tabId: created.window_id, paneId }
  }

  return {
    assertDispatchCompatible: options.assertDispatchCompatible,

    async snapshot() {
      // 状態を見るだけで Rex サーバーを起動しない。
      const result = await runJson<{ panes?: RawPane[] | Record<string, never> }>([
        'do', '--autostart=false', '--json', '-e', SNAPSHOT_SCRIPT,
      ])
      if (result?.panes === undefined) throw new RexCommandError('rex do returned no panes')
      return {
        panes: asArray(result.panes).map((raw) => ({
          paneId: raw.block_id,
          tabId: raw.window_id,
          workspaceId: raw.session_id,
          ...agentStatusOf(raw),
        })),
      }
    },

    async createWorkspace({ cwd, label, group }) {
      if (group === undefined) return createSession(label, cwd)
      const next = groupQueue.then(() => createInGroup(group, label, cwd))
      groupQueue = next.catch(() => {})
      return next
    },

    async runInPane(paneId, command) {
      // 端末に打ち込む CR は Enter と同じ。1回の書き込みで済ませる。
      await run(['send', '-b', paneId, '--', `${command}\r`])
    },

    async submitPrompt(paneId, text) {
      assertPromptTextSupported(text)
      await options.assertDispatchCompatible?.()
      // 貼り付けとして渡すので、改行は送信にならず本文に残る。
      const event = { block_id: paneId, event: { type: 'paste', payload: { text } } }
      await run(['api', 'call', '-s', paneId, 'block.event', JSON.stringify(event)])
      await run(['send-key', '-b', paneId, 'enter'])
    },

    async sendKeys(paneId, ...keys) {
      await run(['send-key', '-b', paneId, ...keys])
    },

    async sendText(paneId, text) {
      assertPromptTextSupported(text)
      await run(['send', '-b', paneId, '--', text])
    },

    async readPane(paneId) {
      return run(['capture', '-b', paneId, '--trim'])
    },

    async focusSession({ workspaceId, tabId }) {
      await run(['window', 'focus', tabId, '-s', workspaceId])
      const opened = await exec(['open', '-a', 'Rex'], { timeoutMs })
      if (opened.exitCode !== 0) throw new RexCommandError(`Rex.app を開けません: ${opened.stderr.trim()}`)

      // 起動直後はまだサーバーに繋がっていない。
      let app = await findApp()
      for (let i = 0; app === null && i < APP_CONNECT_ATTEMPTS; i++) {
        await sleep(APP_CONNECT_INTERVAL_MS)
        app = await findApp()
      }
      if (app === null) throw new RexCommandError('Rex.app がサーバーに接続していません')

      try {
        await run(['-C', app, 'do', 'session.select', `session_id=${workspaceId}`, `window_id=${tabId}`])
      } catch (err) {
        if (err instanceof RexCommandError && err.message.includes('Remote Control')) {
          throw new ConflictError(REMOTE_CONTROL_MESSAGE, { code: 'remote_control_off' })
        }
        throw err
      }
    },

    async closeWorkspace(workspaceId, tabId) {
      if (tabId !== undefined) {
        const { windows } = await runJson<{ windows?: { window_id: string }[] }>([
          'window', 'ls', '-s', workspaceId, '--json',
        ])
        if (windows?.some((w) => w.window_id !== tabId)) {
          if (windows.some((w) => w.window_id === tabId)) {
            await run(['window', 'close', tabId, '-s', workspaceId])
          }
          return
        }
        // 最後のタブを閉じても空のセッションが残るので、セッションごと閉じる。
      }
      await run(['kill', workspaceId])
    },
  }
}
