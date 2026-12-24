import { describe, expect, test } from 'bun:test'
import { actualEntries, ACTUAL_MIN_MINUTES } from '../../public/js/lib/schedule.js'

// ローカル時刻から、DB と同じ UTC の文字列を作る。
const utc = (y, m, d, h, min) => new Date(y, m - 1, d, h, min).toISOString().slice(0, 19).replace('T', ' ')
const todo = (extra) => ({ id: 1, title: 't', status: 'open', startedAt: null, completedAt: null, ...extra })
const NOW = new Date(2026, 11, 22, 15, 0)
const at = (date, t) => actualEntries([todo(t)], date, NOW)[0]

describe('actualEntries', () => {
  test('開始から完了まで', () => {
    const t = { status: 'done', startedAt: utc(2026, 12, 22, 10, 0), completedAt: utc(2026, 12, 22, 11, 30) }
    expect(at('2026-12-22', t)).toMatchObject({ startMin: 600, endMin: 690, state: 'done', label: '10:00–11:30' })
  })

  test('実行中は今まで。日をまたぐものは開始した日と今日にだけ置く', () => {
    const t = { startedAt: utc(2026, 12, 20, 23, 0) }
    expect(at('2026-12-20', t)).toMatchObject({ startMin: 1380, endMin: 1440 })
    expect(at('2026-12-21', t)).toBeUndefined()
    expect(at('2026-12-22', t)).toMatchObject({ startMin: 0, endMin: 900, state: 'running', label: '12/20 23:00–実行中' })
  })

  test('開始の記録が無い完了は印にし、短いものは最小の長さにする', () => {
    const t = { status: 'done', completedAt: utc(2026, 12, 22, 9, 0) }
    expect(at('2026-12-22', t)).toMatchObject({ startMin: 540, endMin: 540 + ACTUAL_MIN_MINUTES, label: '完了 09:00' })
  })

  test('開始も完了も無ければ出さない', () => {
    expect(at('2026-12-22', {})).toBeUndefined()
  })
})
