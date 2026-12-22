import { describe, expect, test } from 'bun:test'
import * as todoRepo from '../../src/db/todoRepo'
// @ts-expect-error 画面側の JS には型定義が無い
import { visibleTodos } from '../../public/js/lib/dayList.js'
import { createTestApp, readJson } from './testApp'

const DAY = '2026-12-22'

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}

type Ctx = ReturnType<typeof createTestApp>

async function listed({ app, deps }: Ctx, date = DAY): Promise<number[]> {
  const { data } = await readJson(await app.request(`/api/day-list?date=${date}`))
  return visibleTodos(data.entries, todoRepo.listAll(deps.db), date).map((t: { id: number }) => t.id)
}

describe('/api/day-list', () => {
  test('既存の TODO と、タイトルから作った新しい TODO を足した順に並べる', async () => {
    const ctx = createTestApp()
    const a = todoRepo.create(ctx.deps.db, { title: 'a' }).id
    await ctx.app.request('/api/day-list', json('POST', { date: DAY, title: '新規' }))
    await ctx.app.request('/api/day-list', json('POST', { date: DAY, todoId: a }))
    const created = todoRepo.listAll(ctx.deps.db).find((t) => t.title === '新規')!.id
    expect(await listed(ctx)).toEqual([created, a])
  })

  test('期日の TODO は自動で載り、手で足すとその後ろに並ぶ', async () => {
    const ctx = createTestApp()
    const due = todoRepo.create(ctx.deps.db, { title: 'due', dueDate: DAY }).id
    const other = todoRepo.create(ctx.deps.db, { title: 'other' }).id
    expect(await listed(ctx)).toEqual([due])
    await ctx.app.request('/api/day-list', json('POST', { date: DAY, todoId: other }))
    expect(await listed(ctx)).toEqual([due, other])
  })

  test('外した TODO は期日があっても戻らず、足し直せる。TODO は消えない', async () => {
    const ctx = createTestApp()
    const due = todoRepo.create(ctx.deps.db, { title: 'due', dueDate: DAY }).id
    await ctx.app.request(`/api/day-list/${due}?date=${DAY}`, { method: 'DELETE' })
    expect(await listed(ctx)).toEqual([])
    expect(todoRepo.getById(ctx.deps.db, due)).not.toBeNull()
    await ctx.app.request('/api/day-list', json('POST', { date: DAY, todoId: due }))
    expect(await listed(ctx)).toEqual([due])
  })

  test('並べ替えでき、期日で載った行は期日が移ると消える', async () => {
    const ctx = createTestApp()
    const x = todoRepo.create(ctx.deps.db, { title: 'x', dueDate: DAY }).id
    const y = todoRepo.create(ctx.deps.db, { title: 'y', dueDate: DAY }).id
    await ctx.app.request('/api/day-list/order', json('PUT', { date: DAY, todoIds: [y, x] }))
    expect(await listed(ctx)).toEqual([y, x])
    todoRepo.update(ctx.deps.db, y, { dueDate: '2026-12-23' })
    expect(await listed(ctx)).toEqual([x])
  })

  test('直近の前のリストを返し、無い TODO は 404、todoId と title の両方は 400', async () => {
    const ctx = createTestApp()
    const a = todoRepo.create(ctx.deps.db, { title: 'a' }).id
    await ctx.app.request('/api/day-list', json('POST', { date: '2026-12-18', todoId: a }))
    const { data } = await readJson(await ctx.app.request(`/api/day-list?date=${DAY}`))
    expect(data.previous).toMatchObject({ date: '2026-12-18', entries: [{ todoId: a, source: 'manual', removed: false }] })
    expect((await ctx.app.request('/api/day-list', json('POST', { date: DAY, todoId: 999 }))).status).toBe(404)
    expect((await ctx.app.request('/api/day-list', json('POST', { date: DAY, todoId: a, title: 't' }))).status).toBe(400)
  })
})
