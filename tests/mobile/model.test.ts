import { describe, expect, test } from 'bun:test'
// @ts-expect-error 画面側は型の無い素の JS
import * as model from '../../mobile/src/lib/model.js'
import { parseConnectionCode } from '../../src/cloud/connection'
import { hashData, newSyncId } from '../../src/cloud/records'

const NOW = Date.UTC(2026, 11, 23, 1, 2, 3)
const DAY = '2026-12-23'

function todo(id: string, extra: Record<string, unknown> = {}) {
  return model.toItem(id, { kind: 'todo', deleted: false, editedAt: 1, data: model.newTodoData({ title: id, ...extra }, NOW) })
}
function row(todoId: string, position: number, extra: Record<string, unknown> = {}) {
  const data = { day: DAY, todoId, position, source: 'manual', removed: false, ...extra }
  return model.toItem(model.dayRecordId(DAY, todoId), { kind: 'day', deleted: false, editedAt: 1, data })
}
/** 書き込みを当てた後の行。 */
function applied(rows: any[], writes: any[]) {
  const map = new Map(rows.map((r) => [r.id, r]))
  for (const { id, record } of writes) map.set(id, model.toItem(id, record))
  return [...map.values()]
}
const listed = (todos: any[], rows: any[]) => model.todayTodos(todos, rows, DAY).map((t: any) => t.id)

describe('Mac 側と形をそろえる', () => {
  test('接続コードを Mac が読める', () => {
    const connection = { projectId: 'my-project', apiKey: 'AIza_x-1', uid: 'u1', email: '豪@example.com', refreshToken: 'r/+=' }
    expect(parseConnectionCode(model.connectionCode(connection))).toEqual(connection)
  })
  test('今日やることの行の id が一致する', () => {
    const data = { day: DAY, todoId: 't1' }
    expect(newSyncId('day', { localId: 1, data, createdAt: '', changedAt: '' })).toBe(model.dayRecordId(DAY, 't1'))
  })
  test('指紋はキーの順に依存しない', () => {
    expect(hashData({ a: 1, b: null })).toBe(hashData({ b: null, a: 1 }))
  })
})

describe('今日やること', () => {
  test('期日が今日の TODO は行が無くても載り、足すと末尾に並ぶ', () => {
    const todos = [todo('due', { dueDate: DAY }), todo('new')]
    const rows = applied([], model.addToTodayWrites(todos, [], DAY, 'new', NOW))
    expect(listed(todos, rows)).toEqual(['due', 'new'])
  })
  test('外した TODO は期日が今日でも載らず、足し直せば末尾に戻る', () => {
    const todos = [todo('a', { dueDate: DAY }), todo('b')]
    let rows = [row('a', 0), row('b', 1)]
    rows = applied(rows, [model.removeFromTodayWrite(rows, DAY, 'a', NOW)])
    expect(listed(todos, rows)).toEqual(['b'])
    rows = applied(rows, model.addToTodayWrites(todos, rows, DAY, 'a', NOW))
    expect(listed(todos, rows)).toEqual(['b', 'a'])
  })
  test('並べ替えは動いた行だけを書く', () => {
    const todos = ['a', 'b', 'c'].map((id) => todo(id))
    const rows = [row('a', 0), row('b', 1), row('c', 2)]
    const writes = model.reorderWrites(rows, DAY, ['b', 'a', 'c'], NOW)
    expect(writes).toHaveLength(2)
    expect(listed(todos, applied(rows, writes))).toEqual(['b', 'a', 'c'])
  })
})

test('編集は見ている版より必ず新しい時刻になり、触らない項目を保つ', () => {
  const previous = { editedAt: NOW + 5000, data: { title: 'a', urgency: 3 } }
  expect(model.buildRecord('todo', previous, { title: 'b' }, NOW)).toEqual({
    kind: 'todo', deleted: false, editedAt: NOW + 5001, data: { title: 'b', urgency: 3 },
  })
})

test('完了と取り消し', () => {
  const done = model.toggleDoneChanges(todo('a', { milestoneId: 'm' }), NOW)
  expect(done).toEqual({ status: 'done', completedAt: '2026-12-23 01:02:03', completedMilestoneId: 'm' })
  expect(model.toggleDoneChanges({ status: 'done' }, NOW)).toEqual({ status: 'open', completedAt: null, completedMilestoneId: null })
})

test('一覧は期限順、期限なしは優先順位順', () => {
  const todos = [todo('none'), todo('high', { urgency: 5 }), todo('later', { dueDate: '2026-12-30' }), todo('soon', { dueDate: '2026-12-24' })]
  expect(model.sortTodos(todos).map((t: any) => t.id)).toEqual(['soon', 'later', 'high', 'none'])
})
