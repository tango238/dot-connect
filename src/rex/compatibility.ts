import type { ExecFn } from './exec'
import { ConflictError } from '../services/errors'

export const DEFAULT_REX_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000
export const REX_VERIFIED_VERSIONS = [{
  version: '1.0.1',
  evidence: '実機の Claude Code で、起動・複数行の依頼送信・状態の遷移・終了を確認。Codex は未確認。',
}] as const

// rexClient.ts が使うサブコマンドと、その --help に出ているべきもの。
// Rex は頻繁に更新されるので版番号では止めず、必要な形が揃っているかで決める。
export const REX_OPERATIONS = [
  { id: 'snapshot', label: '状態取得', command: ['do'], required: ['rex do (ACTION | SCRIPT | -e CODE)', '--eval', '--json', '--autostart'] },
  { id: 'create', label: 'セッション作成', command: ['new'], required: ['rex new [LABEL]', '--cwd', '--json'] },
  { id: 'send', label: '文字入力・エージェント起動', command: ['send'], required: ['rex send [TEXT]', '--block'] },
  { id: 'paste', label: '依頼文の貼り付け', command: ['api', 'call'], required: ['rex api call METHOD', '--session'] },
  { id: 'keys', label: 'キー操作(Enter)', command: ['send-key'], required: ['rex send-key KEY...', '--block'] },
  { id: 'read', label: '画面の読取', command: ['capture'], required: ['rex capture', '--block', '--trim'] },
  { id: 'focus', label: 'タブを開く', command: ['window', 'focus'], required: ['rex window focus', '--session'] },
  { id: 'clients', label: 'Rex.app の検出', command: ['client', 'ls'], required: ['rex client ls', '--json'] },
  { id: 'close', label: 'セッション終了', command: ['kill'], required: ['rex kill SESSION...'] },
] as const

type OperationId = typeof REX_OPERATIONS[number]['id']
export interface RexCompatibility {
  installedVersion: string | null
  previousVersion: string | null
  changedAt: string | null
  status: 'unchecked' | 'verified' | 'unverified' | 'incompatible' | 'missing' | 'error'
  checkedAt: string | null
  lastSuccessfulCheckAt: string | null
  nextCheckAt: string | null
  intervalMs: number
  dispatchAllowed: boolean
  operations: { id: OperationId; label: string; command: string; detected: boolean }[]
  verifiedVersions: typeof REX_VERIFIED_VERSIONS
  latestPublishedVersion: null
  latestPublishedNote: string
  message: string
}

export interface RexCompatibilityMonitor {
  check(force?: boolean): Promise<RexCompatibility>
  assertDispatchCompatible(): Promise<void>
  start(): () => void
}

export function createRexCompatibilityMonitor(
  exec: ExecFn, binary: string,
  options: { intervalMs?: number; timeoutMs?: number; now?: () => number } = {}
): RexCompatibilityMonitor {
  const intervalMs = options.intervalMs ?? DEFAULT_REX_CHECK_INTERVAL_MS
  const timeoutMs = options.timeoutMs ?? 3000
  const now = options.now ?? Date.now
  let lastVersion: string | null = null
  let inFlight: Promise<RexCompatibility> | null = null
  let dueAt = 0
  let timer: ReturnType<typeof setInterval> | undefined
  let state: RexCompatibility = {
    installedVersion: null, previousVersion: null, changedAt: null,
    status: 'unchecked', checkedAt: null, lastSuccessfulCheckAt: null, nextCheckAt: null,
    intervalMs, dispatchAllowed: false, operations: [],
    verifiedVersions: REX_VERIFIED_VERSIONS,
    latestPublishedVersion: null,
    latestPublishedNote: '未確認（公開版のネットワーク照会は行いません）',
    message: '未確認',
  }

  async function probe(): Promise<RexCompatibility> {
    const checkedAt = new Date(now()).toISOString()
    state = { ...state, installedVersion: null, checkedAt, dispatchAllowed: false, operations: [] }
    try {
      const version = await exec([binary, 'version'], { timeoutMs })
      if (version.exitCode !== 0) throw new Error(`rex version failed (exit ${version.exitCode})`)
      const match = /^rex\s+(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\s*$/m.exec(version.stdout)
      if (!match?.[1]) throw new Error('Rexのバージョン出力を解釈できません')
      const installedVersion = match[1]
      if (lastVersion && lastVersion !== installedVersion) {
        state = { ...state, previousVersion: lastVersion, changedAt: checkedAt }
      }
      lastVersion = installedVersion
      state = { ...state, installedVersion }
      const operations = await Promise.all(REX_OPERATIONS.map(async operation => {
        const result = await exec([binary, ...operation.command, '--help'], { timeoutMs })
        const detected = result.exitCode === 0 && operation.required.every(text => result.stdout.includes(text))
        return { id: operation.id, label: operation.label, command: `rex ${operation.command.join(' ')}`, detected }
      }))
      const known = REX_VERIFIED_VERSIONS.some(v => v.version === installedVersion)
      const compatible = operations.every(operation => operation.detected)
      state = { ...state, operations, lastSuccessfulCheckAt: checkedAt,
        status: !compatible ? 'incompatible' : known ? 'verified' : 'unverified',
        dispatchAllowed: compatible,
        message: !compatible ? '必要なCLI形式を確認できないため依頼送信を停止しています。'
          : known ? '動作確認済みの版です。'
          : '動作確認をしていない版ですが、必要なCLI形式は揃っているため利用できます。',
      }
      dueAt = now() + intervalMs
    } catch (err) {
      const missing = typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT'
      state = { ...state, status: missing ? 'missing' : 'error',
        message: missing ? 'Rexが見つかりません。REX_BINとインストール先を確認してください。'
          : `Rexの確認に失敗しました: ${err instanceof Error ? err.message : String(err)}`,
      }
      dueAt = now() + Math.min(intervalMs, 60_000)
    }
    state = { ...state, nextCheckAt: new Date(dueAt).toISOString() }
    return state
  }

  const monitor: RexCompatibilityMonitor = {
    check(force = false) {
      if (inFlight) return inFlight
      if (!force && now() < dueAt) return Promise.resolve(state)
      inFlight = probe().finally(() => { inFlight = null })
      return inFlight
    },
    async assertDispatchCompatible() {
      // Always re-probe before dispatch/submission: an on-disk upgrade must
      // not inherit yesterday's permission to use a command. No send fallback.
      const current = await monitor.check(true)
      if (!current.dispatchAllowed) throw new ConflictError(`Rex ${current.installedVersion ?? '不明'}: ${current.message} 設定から再確認してください。`)
    },
    start() {
      void monitor.check()
      if (timer === undefined) {
        // A wall-clock freshness check also catches sleep/resume.
        timer = setInterval(() => { void monitor.check() }, Math.min(intervalMs, 60_000))
        timer.unref()
      }
      return () => { clearInterval(timer); timer = undefined }
    },
  }
  return monitor
}
