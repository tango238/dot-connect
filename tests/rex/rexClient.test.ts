import { describe, expect, test } from 'bun:test'
import type { ExecFn, ExecResult } from '../../src/rex/exec'
import { createRexClient, REMOTE_CONTROL_MESSAGE, RexCommandError } from '../../src/rex/rexClient'
import { ConflictError } from '../../src/services/errors'

// 応答の形は Rex 1.0.1 の実物から取ったもの。
const ok = (stdout = ''): ExecResult => ({ stdout, stderr: '', exitCode: 0 })
const SESSION = 'session:01a2'
const WINDOW = 'window:01a3'
const BLOCK = 'block:01a4'

function recorder(respond: (cmd: string[]) => ExecResult = () => ok()) {
  const calls: string[][] = []
  const exec: ExecFn = async (cmd) => {
    calls.push(cmd)
    return respond(cmd)
  }
  return { calls, client: createRexClient(exec, '/bin/rex', { sleep: async () => {} }) }
}

const ZSH = { pid: 10, name: 'zsh', path: '/bin/zsh', argv0: '-zsh' }
const CLAUDE = { pid: 20, name: 'claude', path: '/Users/me/.local/bin/claude', argv0: 'claude' }
const CODEX = { pid: 30, name: 'codex', path: '/opt/homebrew/bin/codex', argv0: 'codex' }

async function statusOf(pane: Record<string, unknown>) {
  const { client } = recorder(() =>
    ok(JSON.stringify({ panes: [{ session_id: SESSION, window_id: WINDOW, block_id: BLOCK, ...pane }] }))
  )
  const [result] = (await client.snapshot()).panes
  return result!
}

describe('snapshot', () => {
  test('reads every pane with one command that never starts the server', async () => {
    const { client, calls } = recorder(() => ok('{"panes":{}}'))
    expect(await client.snapshot()).toEqual({ panes: [] })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain('--autostart=false')
  })

  test.each([
    ['idle', 'idle'],
    ['working', 'working'],
    ['blocked', 'blocked'],
    ['done', 'done'],
    ['error', 'blocked'],
    ['some-future-state', 'blocked'],
  ])('maps the reported state %s to %s', async (state, expected) => {
    const pane = await statusOf({ records: [{ state, owner: { pid: 20 } }], foreground: CLAUDE, ancestors: [ZSH] })
    expect(pane).toEqual({ paneId: BLOCK, tabId: WINDOW, workspaceId: SESSION, agentStatus: expected as 'idle' })
  })

  test('a pane at the shell prompt is unknown, even with a leftover done record', async () => {
    expect((await statusOf({ records: {}, foreground: ZSH })).agentStatus).toBe('unknown')
    const leftover = await statusOf({ records: [{ state: 'done', owner: { pid: 20 } }], foreground: ZSH })
    expect(leftover.agentStatus).toBe('unknown')
  })

  test('a program claude runs in the foreground does not hide claude', async () => {
    const vim = { pid: 40, name: 'vim', path: '/usr/bin/vim' }
    const pane = await statusOf({ records: [{ state: 'blocked', owner: { pid: 20 } }], foreground: vim, ancestors: [CLAUDE, ZSH] })
    expect(pane.agentStatus).toBe('blocked')
  })

  test('recognizes a native claude whose process name is its version', async () => {
    const native = { pid: 21, name: '2.1.348', path: '/Users/me/.local/share/claude/versions/2.1.348' }
    expect((await statusOf({ records: [{ state: 'idle' }], foreground: native })).agentStatus).toBe('idle')
  })

  test('child records do not stand in for the agent itself', async () => {
    const pane = await statusOf({ records: [{ id: 'sub/1', state: 'done' }], foreground: CLAUDE })
    expect(pane).toMatchObject({ agentStatus: 'working', statusUnreported: true })
  })

  test('an agent that reports nothing is never called idle', async () => {
    expect(await statusOf({ records: {}, foreground: CODEX })).toMatchObject({ agentStatus: 'working', statusUnreported: true })
  })

  test('fails instead of reporting an empty snapshot when rex fails', async () => {
    const down = recorder(() => ({ stdout: '', stderr: 'Error: no Rex server is running', exitCode: 4 }))
    await expect(down.client.snapshot()).rejects.toThrow(/exit 4.*no Rex server/)
    await expect(recorder(() => ok('oops')).client.snapshot()).rejects.toThrow(RexCommandError)
    await expect(recorder(() => ok('null')).client.snapshot()).rejects.toThrow(RexCommandError)
  })
})

describe('createWorkspace', () => {
  test('creates a labelled session and returns its ids', async () => {
    const { client, calls } = recorder(() =>
      ok(JSON.stringify({ session_id: SESSION, initial_windows: [{ window_id: WINDOW, block_ids: [BLOCK] }] }))
    )
    expect(await client.createWorkspace({ cwd: '/w', label: '#1 x' })).toEqual({ workspaceId: SESSION, tabId: WINDOW, paneId: BLOCK })
    expect(calls).toEqual([['/bin/rex', 'new', '#1 x', '--cwd', '/w', '--json']])
  })

  test('rejects a reply without ids', async () => {
    await expect(recorder(() => ok('{}')).client.createWorkspace({ cwd: '/w', label: 'x' })).rejects.toThrow(RexCommandError)
  })
})

describe('input', () => {
  test('submitPrompt pastes the text verbatim, then presses enter once', async () => {
    const text = '--help "引用"\n  2行目 $(x) `y`'
    const { client, calls } = recorder(() => ok('{}'))
    await client.submitPrompt(BLOCK, text)
    expect(calls).toHaveLength(2)
    expect(calls[0]!.slice(0, 6)).toEqual(['/bin/rex', 'api', 'call', '-s', BLOCK, 'block.event'])
    expect(JSON.parse(calls[0]![6]!)).toEqual({ block_id: BLOCK, event: { type: 'paste', payload: { text } } })
    expect(calls[1]).toEqual(['/bin/rex', 'send-key', '-b', BLOCK, 'enter'])
  })

  test('submitPrompt does not press enter when the paste failed', async () => {
    const { client, calls } = recorder(() => ({ stdout: '', stderr: 'not found', exitCode: 3 }))
    await expect(client.submitPrompt(BLOCK, 'x')).rejects.toThrow(/exit 3/)
    expect(calls).toHaveLength(1)
  })

  test('an error never echoes the prompt', async () => {
    const { client } = recorder(() => ({ stdout: '', stderr: 'nope', exitCode: 1 }))
    const err = (await client.submitPrompt(BLOCK, 'ひみつの依頼').catch((e: unknown) => e)) as Error
    expect(err.message).not.toContain('ひみつ')
  })

  test('runInPane, sendText, sendKeys and readPane address the pane by id', async () => {
    const { client, calls } = recorder(() => ok('screen\n'))
    await client.runInPane(BLOCK, 'claude --model opus')
    await client.sendText(BLOCK, '-x ')
    await client.sendKeys(BLOCK, 'down', 'enter')
    expect(await client.readPane(BLOCK)).toBe('screen\n')
    expect(calls.map((c) => c.slice(1))).toEqual([
      ['send', '-b', BLOCK, '--', 'claude --model opus\r'],
      ['send', '-b', BLOCK, '--', '-x '],
      ['send-key', '-b', BLOCK, 'down', 'enter'],
      ['capture', '-b', BLOCK, '--trim'],
    ])
  })
})

describe('focusSession', () => {
  const clients = JSON.stringify({ clients: [
    { client_id: 'client:cli', info: { kind: 'cli', platform: 'macos' } },
    { client_id: 'client:phone', info: { kind: 'app', platform: 'ios' } },
    { client_id: 'client:mac', info: { kind: 'app', platform: 'macos' } },
  ] })

  test('waits for a just-launched app to connect, then shows the session there', async () => {
    let lookups = 0
    const { client, calls } = recorder((cmd) => ok(cmd[1] === 'client' ? (++lookups < 3 ? '{}' : clients) : ''))
    await client.focusSession({ workspaceId: SESSION, tabId: WINDOW })
    expect(calls[0]).toEqual(['/bin/rex', 'window', 'focus', WINDOW, '-s', SESSION])
    expect(calls[1]).toEqual(['open', '-a', 'Rex'])
    expect(calls.at(-1)).toEqual(['/bin/rex', '-C', 'client:mac', 'do', 'session.select', `session_id=${SESSION}`, `window_id=${WINDOW}`])
  })

  test('tells the user to turn on Remote Control when the app refuses', async () => {
    const { client } = recorder((cmd) => {
      if (cmd[1] === '-C') return { stdout: '', stderr: 'Error: Rex.app is not accepting actions. Turn on Remote Control in its Settings under General.', exitCode: 1 }
      return ok(cmd[1] === 'client' ? clients : '')
    })
    const err = await client.focusSession({ workspaceId: SESSION, tabId: WINDOW }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ConflictError)
    expect((err as Error).message).toBe(REMOTE_CONTROL_MESSAGE)
  })

  test('gives up when the app never connects', async () => {
    await expect(recorder(() => ok('{}')).client.focusSession({ workspaceId: SESSION, tabId: WINDOW })).rejects.toThrow(/接続/)
  })
})

test('closeWorkspace ends the session', async () => {
  const { client, calls } = recorder()
  await client.closeWorkspace(SESSION)
  expect(calls).toEqual([['/bin/rex', 'kill', SESSION]])
})

describe('milestone sessions', () => {
  const GROUP = { key: 'MS#7 ', label: 'MS#7 x' }

  test('同じマイルストーンのセッションがあればタブを足す(表示は切り替えない)', async () => {
    const { client, calls } = recorder((cmd) =>
      cmd[1] === 'ls'
        ? ok(JSON.stringify({ sessions: [{ session_id: 'session:other', label: 'MS#70 y' }, { session_id: SESSION, label: 'MS#7 古い名前' }] }))
        : ok(JSON.stringify({ window_id: WINDOW, block_ids: [BLOCK] }))
    )
    expect(await client.createWorkspace({ cwd: '/w', label: '#1 a', group: GROUP })).toEqual({ workspaceId: SESSION, tabId: WINDOW, paneId: BLOCK })
    expect(calls[1]).toEqual(['/bin/rex', 'window', 'new', '#1 a', '-s', SESSION, '--cwd', '/w', '--focus=false', '--json'])
  })

  test('無ければマイルストーンのセッションを作り、最初のタブに TODO の名前を付ける', async () => {
    const { client, calls } = recorder((cmd) =>
      cmd[1] === 'ls'
        ? ok('{"sessions":[]}')
        : ok(JSON.stringify({ session_id: SESSION, initial_windows: [{ window_id: WINDOW, block_ids: [BLOCK] }] }))
    )
    await client.createWorkspace({ cwd: '/w', label: '#1 a', group: GROUP })
    expect(calls[1]).toEqual(['/bin/rex', 'new', 'MS#7 x', '--cwd', '/w', '--window', '#1 a', '--json'])
  })

  const windows = (...ids: string[]) => (cmd: string[]) =>
    cmd[2] === 'ls' ? ok(JSON.stringify({ windows: ids.map((window_id) => ({ window_id })) })) : ok()

  test('ほかのタブがあれば、そのタブだけを閉じる', async () => {
    const { client, calls } = recorder(windows(WINDOW, 'window:other'))
    await client.closeWorkspace(SESSION, WINDOW)
    expect(calls[1]).toEqual(['/bin/rex', 'window', 'close', WINDOW, '-s', SESSION])
    expect(calls).toHaveLength(2)
  })

  test('最後のタブならセッションごと閉じ、対象のタブが無ければ何も閉じない', async () => {
    const last = recorder(windows(WINDOW))
    await last.client.closeWorkspace(SESSION, WINDOW)
    expect(last.calls[1]).toEqual(['/bin/rex', 'kill', SESSION])
    const gone = recorder(windows('window:other'))
    await gone.client.closeWorkspace(SESSION, WINDOW)
    expect(gone.calls).toHaveLength(1)
  })
})
