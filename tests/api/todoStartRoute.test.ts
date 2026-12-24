import { describe, expect, test } from 'bun:test'
import * as todoRepo from '../../src/db/todoRepo'
import { createTestApp, readJson } from './testApp'

describe('POST /api/todos/:id/start', () => {
  test('最初の開始時刻を記録し、押し直しても変えない。無い TODO は 404', async () => {
    const { app, deps } = createTestApp()
    const id = todoRepo.create(deps.db, { title: 'a' }).id
    const first = (await readJson(await app.request(`/api/todos/${id}/start`, { method: 'POST' }))).data.startedAt
    expect(first).not.toBeNull()
    deps.db.run(`UPDATE todos SET started_at = '2026-01-01 00:00:00' WHERE id = ?`, [id])
    const again = await readJson(await app.request(`/api/todos/${id}/start`, { method: 'POST' }))
    expect(again.data.startedAt).toBe('2026-01-01 00:00:00')
    expect((await app.request('/api/todos/999/start', { method: 'POST' })).status).toBe(404)
  })
})
