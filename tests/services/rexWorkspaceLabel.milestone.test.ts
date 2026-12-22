import { describe, expect, test } from 'bun:test'
import { createDatabase } from '../../src/db/database'
import * as milestoneRepo from '../../src/db/milestoneRepo'
import { milestoneGroup } from '../../src/services/rexWorkspaceLabel'

describe('milestoneGroup', () => {
  test('マイルストーンの番号とタイトルを返し、無ければ undefined', () => {
    const db = createDatabase(':memory:')
    const m = milestoneRepo.create(db, { title: '刷新', startDate: '2026-12-22', targetDate: '2026-12-28' })
    expect(milestoneGroup(db, { milestoneId: m.id })).toEqual({ key: `MS#${m.id} `, label: `MS#${m.id} 刷新` })
    expect(milestoneGroup(db, { milestoneId: null })).toBeUndefined()
    expect(milestoneGroup(db, { milestoneId: 999 })).toBeUndefined()
  })
})
