import { describe, expect, test } from 'bun:test'
import { planProgress } from '../../public/js/lib/planProgress.js'

const ms = (id, extra = {}) => ({ id, title: `m${id}`, status: 'active', linkedCount: 0, doneCount: 0, urgency: 1, importance: 1, targetDate: '2026-12-31', ...extra })
const todo = (id, extra = {}) => ({ id, status: 'open', milestoneId: null, dueDate: null, urgency: 1, importance: 1, ...extra })

describe('planProgress', () => {
  test('完了率と残り件数を出し、未完了を日付の早い順(日付なしは後ろ)に並べる', () => {
    const groups = planProgress(
      [ms(1, { linkedCount: 4, doneCount: 1 }), ms(2, { status: 'done' })],
      [todo(1, { milestoneId: 1 }), todo(2, { milestoneId: 1, dueDate: '2026-12-25' }), todo(3, { milestoneId: 1, status: 'done' })]
    )
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ pct: 25, remaining: 2 })
    expect(groups[0].todos.map((t) => t.id)).toEqual([2, 1])
  })

  test('進行中のマイルストーンに無い未完了は末尾にまとめる', () => {
    const groups = planProgress([ms(1), ms(2, { status: 'skipped' })], [todo(1), todo(2, { milestoneId: 2 })])
    expect(groups.map((g) => g.milestone?.id ?? null)).toEqual([1, null])
    expect(groups[1].todos.map((t) => t.id)).toEqual([1, 2])
  })
})
