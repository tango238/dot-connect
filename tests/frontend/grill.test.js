import { describe, expect, test } from 'bun:test'
import { grillButton, isGrilled, todayButton } from '../../public/js/lib/grill.js'

describe('grillButton', () => {
  test('done todos get none', () => {
    expect(grillButton({ status: 'done', grillDir: null, sessionState: null })).toBeNull()
    expect(grillButton({ status: 'done', grillDir: '/x', sessionState: 'idle' })).toBeNull()
  })
  test('a normal task session gets none', () => {
    expect(grillButton({ status: 'open', grillDir: null, sessionState: 'working' })).toBeNull()
  })
  test('grillDir set -> Grilled, even if the session died', () => {
    for (const sessionState of ['working', 'idle', null]) {
      const b = grillButton({ status: 'open', grillDir: '/tmp/g', sessionState })
      expect(b.action).toBe('grilled')
      expect(b.label).toBe('Grilled')
      expect(b.title.length).toBeGreaterThan(0)
    }
  })
  test('no session, no grillDir -> Grill', () => {
    const b = grillButton({ status: 'open', grillDir: null, sessionState: null })
    expect(b.action).toBe('grill')
    expect(b.label).toBe('プロンプトを作成')
  })
  test('a Grilled todo gets no Grill button (the row offers 今日に追加 instead)', () => {
    expect(grillButton({ status: 'open', grillDir: null, sessionState: null, grilledAt: '2026-11-01 00:00:00' })).toBeNull()
  })
  test('missing grillDir (older payload) behaves like null', () => {
    expect(grillButton({ status: 'open', sessionState: null }).action).toBe('grill')
  })
})

describe('isGrilled / todayButton', () => {
  const grilled = { id: 7, status: 'open', grillDir: null, sessionState: null, grilledAt: '2026-11-01 00:00:00' }
  test('isGrilled needs grilledAt and no grill in progress', () => {
    expect(isGrilled(grilled)).toBe(true)
    expect(isGrilled({ ...grilled, grillDir: '/g' })).toBe(false)
    expect(isGrilled({ ...grilled, grilledAt: null })).toBe(false)
    expect(isGrilled(undefined)).toBe(false)
  })
  test('今日に追加を出し、入っていれば印、完了・セッション中・Grill 中は出さない', () => {
    expect(todayButton(grilled, [])).toMatchObject({ registered: false, action: 'add-to-today', label: '今日に追加' })
    expect(todayButton(grilled, [7])).toMatchObject({ registered: true, label: '今日やる' })
    expect(todayButton({ ...grilled, status: 'done' }, [])).toBeNull()
    expect(todayButton({ ...grilled, sessionState: 'working' }, [])).toBeNull()
    expect(todayButton({ ...grilled, grillDir: '/g' }, [])).toBeNull()
  })
})
