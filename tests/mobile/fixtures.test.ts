import { expect, test } from 'bun:test'
// @ts-expect-error 画面側は型の無い素の JS
import * as model from '../../mobile/src/lib/model.js'
import { applyRemote, createIdMap } from '../../src/cloud/ledger'
import { hashData, readRecords } from '../../src/cloud/records'
import { createDatabase } from '../../src/db/database'
import fixture from '../fixtures/phone-records.json'

// スマホ側(Web と Android)が作るレコードの見本。Android 側は RecordsTest.kt が
// 同じファイルを読む。3つの実装の形がずれたら、どれかが落ちる。
const { now, day, todo, dayRow } = fixture

test('Web 画面は見本どおりのレコードを作る', () => {
  expect(model.newTodoData({ title: todo.title, description: todo.description }, now)).toEqual(todo)
  const [write] = model.addToTodayWrites([model.toItem('t1', { data: todo })], [], day, 't1', now)
  expect(write.id).toBe(dayRow.id)
  expect(write.record.data).toEqual(dayRow.data)
})

test('Mac は見本を欠けなく取り込む', () => {
  const db = createDatabase(':memory:')
  const base = { deleted: false, editedAt: now }
  const applied = applyRemote(db, [
    { ...base, syncId: 't1', kind: 'todo', data: todo },
    { ...base, syncId: dayRow.id, kind: 'day', data: dayRow.data },
  ])
  expect(applied).toBe(2)
  const ids = createIdMap(db)
  expect(hashData(readRecords(db, 'todo', ids)[0]!.data)).toBe(hashData(todo))
  expect(hashData(readRecords(db, 'day', ids)[0]!.data)).toBe(hashData(dayRow.data))
})
