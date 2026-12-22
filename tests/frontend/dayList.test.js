import { describe, expect, test } from 'bun:test'
import { autoRunPlan, candidateGroups, dispatchReadiness, moveId, queueModeLabel, visibleTodos } from '../../public/js/lib/dayList.js'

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

const DAY = '2026-12-22'
const todo = (id, extra = {}) => ({ id, title: `t${id}`, status: 'open', sessionState: null, dueDate: null, urgency: 1, importance: 1, ...extra })
const entry = (todoId, source = 'manual', removed = false) => ({ todoId, source, removed })

describe('visibleTodos', () => {
  test('手で足した順に並び、期日がその日の TODO は行が無くても後ろに優先順で載る', () => {
    const todos = [todo(1), todo(2), todo(3, { dueDate: DAY }), todo(4, { dueDate: DAY, urgency: 5 })]
    expect(visibleTodos([entry(2), entry(1)], todos, DAY).map((t) => t.id)).toEqual([2, 1, 4, 3])
  })

  test('外した TODO と、期日が移った due の行は載らない', () => {
    const todos = [todo(1, { dueDate: DAY }), todo(2, { dueDate: '2026-12-23' })]
    expect(visibleTodos([entry(1, 'due', true), entry(2, 'due')], todos, DAY)).toEqual([])
  })
})

describe('candidateGroups', () => {
  const todos = [todo(1, { dueDate: '2026-12-01' }), todo(2), todo(3), todo(4, { status: 'done' }), todo(5)]
  const previous = { date: '2026-12-21', entries: [entry(2), entry(4)] }

  test('期限超過・前回の未完了・その他に分け、載っている TODO と完了は出さない', () => {
    const groups = candidateGroups(todos, [5], previous, DAY)
    expect(groups.overdue.map((t) => t.id)).toEqual([1])
    expect(groups.unfinished.map((t) => t.id)).toEqual([2])
    expect(groups.others.map((t) => t.id)).toEqual([3])
  })

  test('番号やタイトルで絞り込める', () => {
    const groups = candidateGroups(todos, [], null, DAY, '#3')
    expect([...groups.overdue, ...groups.unfinished, ...groups.others].map((t) => t.id)).toEqual([3])
  })
})
