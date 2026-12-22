import { describe, expect, test } from 'bun:test'
import * as todoRepo from '../../src/db/todoRepo'
import { createTestApp, readJson } from './testApp'

describe('GET /api/reports/weekly/stats', () => {
  test('returns live statistics for the requested week computed from the DB', async () => {
    const { app, deps } = createTestApp()
    deps.db.run(
      `INSERT INTO todos (title, status, created_at, completed_at) VALUES ('t', 'done', '2026-07-21 09:00:00', '2026-07-21 10:00:00')`
    )
    const res = await app.request('/api/reports/weekly/stats?weekStart=2026-07-20')
    const body = await readJson(res)
    expect(res.status).toBe(200)
    expect(body.data.weekStart).toBe('2026-07-20')
    expect(body.data.weekEnd).toBe('2026-07-26')
    expect(body.data.completedCount).toBe(1)
    expect(body.data.createdCount).toBe(1)
    expect(body.data.fastest).toEqual([
      expect.objectContaining({ title: 't', leadMinutes: 60 }),
    ])
    expect(body.data.daily).toHaveLength(7)
  })

  test('defaults to the current week (a Monday) when weekStart is omitted', async () => {
    const { app } = createTestApp()
    const res = await app.request('/api/reports/weekly/stats')
    const body = await readJson(res)
    expect(res.status).toBe(200)
    const monday = new Date(`${body.data.weekStart}T12:00:00`)
    expect(monday.getDay()).toBe(1)
    expect(body.data.completedCount).toBe(0)
  })

  test('returns 400 for a malformed weekStart', async () => {
    const { app } = createTestApp()
    const res = await app.request('/api/reports/weekly/stats?weekStart=2026-7-1')
    expect(res.status).toBe(400)
  })
})

describe('completed record in weekly stats', () => {
  test('その週に完了した TODO を並べる', async () => {
    const { app, deps } = createTestApp()
    const id = todoRepo.create(deps.db, { title: '終わった仕事' }).id
    todoRepo.create(deps.db, { title: 'まだ' })
    deps.db.run(`UPDATE todos SET status = 'done', completed_at = '2026-07-22 03:00:00' WHERE id = ?`, [id])
    const res = await app.request('/api/reports/weekly/stats?weekStart=2026-07-20')
    expect((await readJson(res)).data.completed).toEqual([
      { id, title: '終わった仕事', milestoneTitle: null, completedAt: '2026-07-22 03:00:00' },
    ])
  })
})
