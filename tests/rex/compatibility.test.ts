import { describe, expect, test } from 'bun:test'
import { createRexCompatibilityMonitor, REX_OPERATIONS } from '../../src/rex/compatibility'
import type { ExecFn } from '../../src/rex/exec'
import { createRexClient } from '../../src/rex/rexClient'
import { createDatabase } from '../../src/db/database'
import * as todoRepo from '../../src/db/todoRepo'
import { dispatchTodo } from '../../src/services/dispatchService'

function fixture() {
  let version = '1.0.1'
  let broken: string | null = null
  let error: Error | null = null
  const calls: string[][] = []
  const exec: ExecFn = async (cmd, options) => {
    calls.push(cmd)
    expect(options?.timeoutMs).toBe(3000)
    if (error) throw error
    if (cmd[1] === 'version') return { stdout: `rex ${version}\ncommit: abc\nbuilt: x\n`, stderr: '', exitCode: 0 }
    expect(cmd.at(-1)).toBe('--help')
    const op = REX_OPERATIONS.find(o => o.command.join(' ') === cmd.slice(1, -1).join(' '))!
    return { stdout: op.id === broken ? 'Usage:\n  rex [command] [flags]' : op.required.join('\n'), stderr: '', exitCode: 0 }
  }
  return { exec, calls, version: (v: string) => { version = v }, break: (op: string | null) => { broken = op }, error: (e: Error | null) => { error = e } }
}
const readOnly = (calls: string[][]) => calls.every(c => ['--help', 'version'].includes(c.at(-1)!))

describe('Rex compatibility checks', () => {
  test('a verified version with every command available may dispatch', async () => {
    const f = fixture()
    const info = await createRexCompatibilityMonitor(f.exec, '/test/rex').check()
    expect(info.status).toBe('verified')
    expect(info.dispatchAllowed).toBe(true)
    expect(info.operations).toHaveLength(REX_OPERATIONS.length)
    expect(info.verifiedVersions[0].evidence).toContain('未確認')
    expect(readOnly(f.calls)).toBe(true)
  })

  test('another version may dispatch as long as the commands keep their shape', async () => {
    const f = fixture(); f.version('1.2.0')
    const monitor = createRexCompatibilityMonitor(f.exec, 'rex')
    expect(await monitor.check()).toMatchObject({ status: 'unverified', dispatchAllowed: true })
    await expect(monitor.assertDispatchCompatible()).resolves.toBeUndefined()
  })

  test.each(REX_OPERATIONS.map(o => o.id))('a missing %s command stops dispatch, even on a verified version', async (id) => {
    const f = fixture(); f.break(id)
    const monitor = createRexCompatibilityMonitor(f.exec, 'rex')
    expect(await monitor.check()).toMatchObject({ status: 'incompatible', dispatchAllowed: false })
    await expect(monitor.assertDispatchCompatible()).rejects.toThrow(/確認できない/)
  })

  test('caches for 24 hours, coalesces probes, and rechecks on resume/manual refresh', async () => {
    const f = fixture()
    let now = Date.UTC(2026, 9, 5)
    const monitor = createRexCompatibilityMonitor(f.exec, 'rex', { now: () => now })
    const first = monitor.check()
    expect(monitor.check(true)).toBe(first)
    const initial = await first
    const count = f.calls.length
    now += 23 * 3600_000
    await monitor.check()
    expect(f.calls.length).toBe(count)
    now += 2 * 3600_000 // app returns from sleep
    f.version('1.0.2')
    const updated = await monitor.check()
    expect(updated.installedVersion).toBe('1.0.2')
    expect(updated.previousVersion).toBe('1.0.1')
    expect(updated.changedAt).not.toBeNull()
    expect(updated.checkedAt).not.toBe(initial.checkedAt)
    await monitor.check(true)
    expect(f.calls.length).toBe(count + 2 * (REX_OPERATIONS.length + 1))
  })

  test('missing, timeout/failure and malformed output revoke cached permission and can recover', async () => {
    const f = fixture()
    let now = Date.UTC(2026, 9, 5)
    const monitor = createRexCompatibilityMonitor(f.exec, 'rex', { now: () => now })
    const initial = await monitor.check()
    for (const error of [Object.assign(new Error('missing'), { code: 'ENOENT' }), new Error('timeout')]) {
      f.error(error)
      const failed = await monitor.check(true)
      expect(failed.status).toBe('code' in error ? 'missing' : 'error')
      expect(failed.dispatchAllowed).toBe(false)
      expect(failed.installedVersion).toBeNull()
      expect(failed.lastSuccessfulCheckAt).toBe(initial.lastSuccessfulCheckAt)
      expect(Date.parse(failed.nextCheckAt!)).toBe(now + 60_000)
    }
    f.error(null); f.version('invalid')
    expect((await monitor.check(true)).status).toBe('error')
    now += 60_001; f.version('1.0.1')
    expect((await monitor.check()).dispatchAllowed).toBe(true)
  })

  test('startup performs a check and its timer can be stopped', async () => {
    const f = fixture()
    const monitor = createRexCompatibilityMonitor(f.exec, 'rex')
    const stop = monitor.start()
    expect((await monitor.check()).checkedAt).not.toBeNull()
    stop()
  })

  test('an incompatible rex stops dispatch before a session, and submission before the paste', async () => {
    const f = fixture(); f.break('paste')
    const monitor = createRexCompatibilityMonitor(f.exec, 'rex')
    const client = createRexClient(f.exec, 'rex', {
      assertDispatchCompatible: () => monitor.assertDispatchCompatible(),
    })
    const db = createDatabase(':memory:')
    try {
      const todo = todoRepo.create(db, { title: 'dummy', workspacePath: '/tmp' })
      await expect(dispatchTodo(db, client, todo.id, { claudeBin: 'mock' })).rejects.toThrow(/確認できない/)
      expect(todoRepo.getById(db, todo.id)?.herdrPaneId).toBeNull()
      await expect(client.submitPrompt('block:1', 'never submit')).rejects.toThrow(/確認できない/)
      expect(readOnly(f.calls)).toBe(true)
    } finally { db.close() }
  })
})
