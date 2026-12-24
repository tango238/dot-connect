export interface ExecResult {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

export interface ExecOptions {
  readonly timeoutMs?: number
  readonly env?: Record<string, string>
}

export type ExecFn = (cmd: string[], options?: ExecOptions) => Promise<ExecResult>

export class ExecTimeoutError extends Error {
  constructor(cmd: string[], timeoutMs: number) {
    super(`Command '${cmd.join(' ')}' timed out after ${timeoutMs}ms`)
    this.name = 'ExecTimeoutError'
  }
}

// Rex の端末から起動されると、その端末を指す変数を引き継ぐ。端末が閉じられた
// 後は rex が既定の対象を決められず、対象の要らないコマンドまで失敗するので
// 渡さない。REX_SERVER は接続先なので残す。
export function childEnv(
  base: Record<string, string | undefined>,
  extra?: Record<string, string>
): Record<string, string | undefined> {
  const { REX_BLOCK: _block, REX_SESSION: _session, ...rest } = base
  return { ...rest, ...extra }
}

// Real process execution, isolated behind ExecFn so callers (and tests) can
// inject a fake instead of spawning real processes. rex/claude invocations
// must always go through this seam — never call Bun.spawn directly elsewhere.
export const spawnExec: ExecFn = async (cmd, options) => {
  const proc = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe', env: childEnv(process.env, options?.env) })
  const timeoutMs = options?.timeoutMs

  const resultPromise = (async (): Promise<ExecResult> => {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    return { stdout, stderr, exitCode }
  })()

  if (timeoutMs === undefined) {
    return resultPromise
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      proc.kill()
      reject(new ExecTimeoutError(cmd, timeoutMs))
    }, timeoutMs)
  })

  try {
    return await Promise.race([resultPromise, timeoutPromise])
  } finally {
    clearTimeout(timer)
  }
}
