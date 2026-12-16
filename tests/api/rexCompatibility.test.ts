import { expect, test } from 'bun:test'
import { createRexRoutes } from '../../src/api/rexRoutes'
import { createTestApp, readJson } from './testApp'
import { createRexCompatibilityMonitor } from '../../src/rex/compatibility'

test('compatibility endpoints expose a cached failure and manually recheck without agent actions', async () => {
  const { deps } = createTestApp()
  const calls: string[][] = []
  const monitor = createRexCompatibilityMonitor(async cmd => {
    calls.push(cmd)
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  }, 'rex')
  const app = createRexRoutes({ ...deps, rexCompatibility: monitor })
  for (let i = 0; i < 2; i++) {
    const result = await readJson(await app.request('/compatibility'))
    expect(result.data.status).toBe('missing')
    expect(result.data.dispatchAllowed).toBe(false)
  }
  expect(calls).toHaveLength(1)
  const result = await readJson(await app.request('/compatibility/check', { method: 'POST' }))
  expect(result.data.status).toBe('missing')
  expect(calls).toEqual([['rex', 'version'], ['rex', 'version']])
})
