import { describe, expect, test } from 'bun:test'
import { autoRunPlan, dispatchReadiness, moveId, queueModeLabel } from '../../public/js/lib/weekQueue.js'

const ready = (id, extra = {}) => ({ id, title: `t${id}`, status: 'open', sessionState: null, grillDir: null, grilledAt: '2026-11-01 00:00:00', workspacePath: '/w', ...extra })

describe('moveId', () => {
  test('moves within bounds and leaves edges and unknown ids alone', () => {
    expect(moveId([1, 2, 3], 2, -1)).toEqual([2, 1, 3])
    expect(moveId([1, 2, 3], 2, 1)).toEqual([1, 3, 2])
    expect(moveId([1, 2, 3], 1, -1)).toEqual([1, 2, 3])
    expect(moveId([1, 2, 3], 3, 1)).toEqual([1, 2, 3])
    expect(moveId([1, 2, 3], 9, 1)).toEqual([1, 2, 3])
  })
})

describe('dispatchReadiness', () => {
  test('requires open, no session, not grilling, grilled, and a workspace', () => {
    expect(dispatchReadiness(ready(1))).toBeNull()
    expect(dispatchReadiness(ready(1, { status: 'done' }))).toBe('完了済み')
    expect(dispatchReadiness(ready(1, { grillDir: '/g' }))).toContain('Grill 中')
    expect(dispatchReadiness(ready(1, { sessionState: 'working' }))).toBe('実行中')
    // Grill は内容を詰める手段で、投入の条件ではない(Rex か自分かは TODO 側の判定)
    expect(dispatchReadiness(ready(1, { grilledAt: null }))).toBeNull()
    expect(dispatchReadiness(ready(1, { queueDispatch: false }))).toContain('自分でやる')
    expect(dispatchReadiness(ready(1, { workspacePath: null }))).toContain('作業ディレクトリ')
    expect(dispatchReadiness(undefined)).toContain('見つかりません')
  })
})

describe('autoRunPlan', () => {
  test('proposes the first ready todo in order and lists why the others wait', () => {
    const queue = [ready(1, { workspacePath: null }), ready(2), ready(3), ready(4, { status: 'done' })]
    const plan = autoRunPlan(queue)
    expect(plan.candidate.id).toBe(2)
    expect(plan.waiting.map((w) => [w.todo.id, w.reason])).toEqual([[1, '作業ディレクトリ未設定']])
    expect(plan.done).toBe(1)
  })

  test('skipped ids are passed over, and running ones are not listed as waiting', () => {
    const queue = [ready(1), ready(2, { sessionState: 'working' }), ready(3)]
    const plan = autoRunPlan(queue, new Set([1]))
    expect(plan.candidate.id).toBe(3)
    expect(plan.running).toBe(1)
    expect(plan.waiting.map((w) => w.todo.id)).toEqual([1])
  })

  test('nothing ready → no candidate', () => {
    expect(autoRunPlan([ready(1, { workspacePath: null })]).candidate).toBeNull()
    expect(autoRunPlan([])).toMatchObject({ candidate: null, waiting: [] })
  })
})

describe('queueModeLabel', () => {
  test('rex rows and 自分 rows get their label; done rows get none', () => {
    expect(queueModeLabel(ready(1))).toMatchObject({ mode: 'herdr', label: 'Rex' })
    expect(queueModeLabel(ready(1, { queueDispatch: false }))).toMatchObject({ mode: 'self', label: '自分' })
    expect(queueModeLabel(ready(1, { status: 'done' }))).toBeNull()
    expect(queueModeLabel(null)).toBeNull()
  })
})

describe('queueDispatch flag', () => {
  test('a row marked 自分でやる is never a candidate, even when grilled and ready', () => {
    expect(dispatchReadiness(ready(1, { queueDispatch: false }))).toContain('Rex に投入しない')
    const queue = [ready(1, { queueDispatch: false }), ready(2)]
    const plan = autoRunPlan(queue)
    expect(plan.candidate.id).toBe(2)
    expect(plan.waiting.map((w) => w.todo.id)).toEqual([1])
  })
})
