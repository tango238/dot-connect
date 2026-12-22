import { describe, expect, test } from 'bun:test'
import { createDatabase } from '../../src/db/database'
import * as todoRepo from '../../src/db/todoRepo'
import { ExecTimeoutError, type ExecResult } from '../../src/rex/exec'
import { createRexClient } from '../../src/rex/rexClient'
import { dispatchTodo } from '../../src/services/dispatchService'

// Real client + argv-level fake: no Rex or external agents are launched.
const ok = (value: unknown = ''): ExecResult => ({
  stdout: typeof value === 'string' ? value : JSON.stringify(value), stderr: '', exitCode: 0,
})
const CREATED = { session_id: 'session:8', initial_windows: [{ window_id: 'window:8', block_ids: ['block:8'] }] }
const snapshot = (agent: 'claude' | 'codex', state: string | null) => ({ panes: [{
  session_id: 'session:8', window_id: 'window:8', block_id: 'block:8',
  records: state === null ? {} : [{ state }], foreground: { pid: 1, name: agent },
}] })
const FAST = { claudeBin: 'claude', sleep: async () => {}, settleMs: 0, agentReadyTimeoutMs: 0, deliveryConfirmTimeoutMs: 0 }

describe('dispatch through the Rex CLI', () => {
  test.each(['working', 'idle', 'read-error', 'timeout', 'rejected'])('submits once, without retyping: %s', async (outcome) => {
    const db = createDatabase(':memory:')
    const todo = todoRepo.create(db, { title: 'test', workspacePath: '/tmp' })
    const calls: string[][] = []
    let pasted = false
    const text = '--日本語の確認 "引用" と \'引用\'\n  空白 - --wait $(echo never) `never`'
    const client = createRexClient(async (cmd) => {
      calls.push(cmd)
      if (cmd[1] === 'new') return ok(CREATED)
      if (cmd[1] === 'window' && cmd[2] === 'ls') return ok({ windows: [{ window_id: 'window:8' }] })
      if (cmd[1] === 'do') {
        if (pasted && outcome === 'read-error') throw new Error('snapshot unavailable')
        return ok(snapshot('claude', pasted && outcome === 'working' ? 'working' : 'idle'))
      }
      if (cmd[1] === 'api') {
        expect(JSON.parse(cmd.at(-1)!).event.payload.text).toBe(text)
        pasted = true
        if (outcome === 'timeout') throw new ExecTimeoutError(cmd, 10_000)
        if (outcome === 'rejected') return { stdout: '', stderr: 'rejected', exitCode: 2 }
      }
      return ok()
    }, 'rex')
    try {
      const pending = dispatchTodo(db, client, todo.id, { ...FAST, promptBody: text })
      if (outcome === 'rejected') {
        await expect(pending).rejects.toThrow(/exit 2.*rejected/)
        expect(todoRepo.getById(db, todo.id)?.herdrPaneId).toBeNull()
        expect(calls.filter((c) => c[1] === 'kill')).toEqual([['rex', 'kill', 'session:8']])
      } else {
        expect(await pending).toMatchObject({ promptDelivered: outcome === 'working', herdrPaneId: 'block:8' })
        expect(calls.some((c) => c[1] === 'kill')).toBe(false)
      }
      expect(calls.filter((c) => c[1] === 'api')).toHaveLength(1)
      expect(calls.filter((c) => c[1] === 'send-key').length).toBeLessThanOrEqual(1)
    } finally { db.close() }
  })

  test('a Codex that reports no status is sent the prompt, but delivery stays unconfirmed', async () => {
    const db = createDatabase(':memory:')
    const todo = todoRepo.create(db, { title: 'test', workspacePath: '/tmp', model: 'codex' })
    const client = createRexClient(async (cmd) => {
      if (cmd[1] === 'new') return ok(CREATED)
      return ok(cmd[1] === 'do' ? snapshot('codex', null) : '')
    }, 'rex')
    expect((await dispatchTodo(db, client, todo.id, FAST)).promptDelivered).toBe(false)
    db.close()
  })

  test('a claude that has not reported yet is still starting, not ready', async () => {
    const db = createDatabase(':memory:')
    const todo = todoRepo.create(db, { title: 'test', workspacePath: '/tmp' })
    const client = createRexClient(async (cmd) => {
      if (cmd[1] === 'new') return ok(CREATED)
      return ok(cmd[1] === 'do' ? snapshot('claude', null) : '')
    }, 'rex')
    await expect(dispatchTodo(db, client, todo.id, FAST)).rejects.toThrow(/起動を確認できません/)
    db.close()
  })
})

test('concurrent requests for one TODO create and submit only once', async () => {
  const db = createDatabase(':memory:')
  const todo = todoRepo.create(db, { title: 'test', workspacePath: '/tmp' })
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  let creates = 0
  let pastes = 0
  const client = createRexClient(async (cmd) => {
    if (cmd[1] === 'new') {
      creates++
      await gate
      return ok(CREATED)
    }
    if (cmd[1] === 'do') return ok(snapshot('claude', pastes ? 'working' : 'idle'))
    if (cmd[1] === 'api') pastes++
    return ok()
  }, 'rex')
  const first = dispatchTodo(db, client, todo.id, FAST)
  await expect(dispatchTodo(db, client, todo.id, FAST)).rejects.toThrow(/in progress/)
  release()
  await first
  expect(creates).toBe(1)
  expect(pastes).toBe(1)
  db.close()
})
