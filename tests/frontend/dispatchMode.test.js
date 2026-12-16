import { describe, expect, test } from 'bun:test'
import { DISPATCH_MODE_OPTIONS, dispatchDecision, dispatchModeLabel, dispatchModeNote, isRexTask } from '../../public/js/lib/dispatchMode.js'

const base = { dispatchMode: null, workspacePath: null, grilledAt: null }

describe('dispatchDecision / isRexTask', () => {
  test('explicit mode wins over everything', () => {
    expect(dispatchDecision({ ...base, dispatchMode: 'herdr' })).toMatchObject({ rex: true, mode: 'herdr' })
    expect(dispatchDecision({ ...base, dispatchMode: 'self', workspacePath: '/w', grilledAt: '2026-11-01 00:00:00' })).toMatchObject({ rex: false, mode: 'self' })
  })
  test('auto: a workspace or Grilled makes it rex, neither makes it self', () => {
    expect(dispatchDecision({ ...base, workspacePath: '/w' })).toMatchObject({ rex: true, mode: 'auto', reason: '作業ディレクトリあり' })
    expect(dispatchDecision({ ...base, grilledAt: '2026-11-01 00:00:00' })).toMatchObject({ rex: true, mode: 'auto', reason: 'Grilled 済み' })
    expect(dispatchDecision(base)).toMatchObject({ rex: false, mode: 'auto' })
    expect(isRexTask({ ...base, workspacePath: '/w' })).toBe(true)
    expect(isRexTask(base)).toBe(false)
    expect(isRexTask(undefined)).toBe(false)
  })
  test('older payloads without dispatchMode behave as auto', () => {
    expect(isRexTask({ workspacePath: '/w' })).toBe(true)
    expect(isRexTask({})).toBe(false)
  })
})

describe('dispatchModeNote / dispatchModeLabel / options', () => {
  test('note only for auto', () => {
    expect(dispatchModeNote({ ...base, workspacePath: '/w' })).toBe('いまは Rex(作業ディレクトリあり)')
    expect(dispatchModeNote(base)).toBe('いまは 自分(作業ディレクトリも Grilled も無し)')
    expect(dispatchModeNote({ ...base, dispatchMode: 'self' })).toBeNull()
  })
  test('labels follow the options', () => {
    expect(DISPATCH_MODE_OPTIONS.map((o) => o.value)).toEqual(['', 'herdr', 'self'])
    expect(dispatchModeLabel(null)).toBe('自動')
    expect(dispatchModeLabel('herdr')).toBe('Rex に投入')
    expect(dispatchModeLabel('self')).toBe('自分でやる')
  })
})
