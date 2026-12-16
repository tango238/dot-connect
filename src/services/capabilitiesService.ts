import type { ExecFn } from '../rex/exec'

export interface Capabilities {
  readonly dispatch: boolean
  readonly sessionFocus: boolean
  readonly mcpBinPath: string | null
}

export interface DetectCapabilitiesOptions {
  readonly platform: string
  readonly rexBin: string
  readonly claudeBin: string
  readonly mcpBinPath: string | null
}

// Dispatch and session focus drive Rex.app on this Mac, so non-darwin
// platforms skip the `which` probes entirely.
async function which(exec: ExecFn, bin: string): Promise<boolean> {
  try {
    const result = await exec(['which', bin], { timeoutMs: 3000 })
    return result.exitCode === 0
  } catch {
    return false
  }
}

// Session focus only needs rex (to find/focus the pane); dispatch also
// needs claude itself, since it types a prompt into a `claude` invocation.
export async function detectCapabilities(
  exec: ExecFn,
  opts: DetectCapabilitiesOptions
): Promise<Capabilities> {
  if (opts.platform !== 'darwin') {
    return { dispatch: false, sessionFocus: false, mcpBinPath: opts.mcpBinPath }
  }

  const rexFound = await which(exec, opts.rexBin)
  const sessionFocus = rexFound
  const dispatch = sessionFocus && (await which(exec, opts.claudeBin))

  return { dispatch, sessionFocus, mcpBinPath: opts.mcpBinPath }
}
