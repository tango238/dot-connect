import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { previewMigration, runMigration } from '../../src/cloud/migrate'
import { createDatabase } from '../../src/db/database'
import * as todoCommentRepo from '../../src/db/todoCommentRepo'
import * as todoRepo from '../../src/db/todoRepo'
import { FakeCloud, connectionCode } from './fakeCloud'

function seed(): { dir: string; dbPath: string } {
  const dir = mkdtempSync(join(tmpdir(), 'dc-migrate-'))
  const dbPath = join(dir, 'dot-connect.db')
  const db = createDatabase(dbPath)
  const todo = todoRepo.create(db, { title: 'a' })
  todoRepo.create(db, { title: 'b' })
  todoCommentRepo.create(db, { todoId: todo.id, body: 'log' })
  db.close()
  return { dir, dbPath }
}

test('予行は件数だけ返し、DB にも隣にも何も残さない', () => {
  const { dir, dbPath } = seed()
  const before = readdirSync(dir)
  expect(previewMigration(dbPath)).toEqual({ label: 0, milestone: 0, todo: 2, comment: 1, pullRequest: 0, day: 0 })
  expect(readdirSync(dir)).toEqual(before)
})

test('バックアップを取って移し、何度実行しても重複しない', async () => {
  const { dbPath } = seed()
  const cloud = new FakeCloud()
  const first = await runMigration(dbPath, connectionCode(), { createRemote: () => cloud })
  expect(existsSync(first.backupPath)).toBe(true)
  expect(first.remote).toEqual(first.local)
  expect(first.mismatched).toBe(0)

  const again = await runMigration(dbPath, null, { createRemote: () => cloud })
  expect(again).toMatchObject({ mismatched: 0, remote: first.remote })
  expect(cloud.docs.size).toBe(3)
})

test('クラウド側に欠けや余分があれば数える', async () => {
  const { dbPath } = seed()
  const cloud = new FakeCloud()
  const pull = cloud.pull.bind(cloud)
  let calls = 0
  // 3回目の pull(照合)でだけ1件欠けさせる。
  cloud.pull = async (cursor) => {
    const result = await pull(cursor)
    return ++calls === 3 ? { ...result, records: result.records.slice(1) } : result
  }
  expect((await runMigration(dbPath, connectionCode(), { createRemote: () => cloud })).mismatched).toBe(1)
})

test('無い DB は作らずに失敗する', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'dc-migrate-')), 'missing.db')
  await expect(runMigration(path, connectionCode())).rejects.toThrow('DB が見つかりません')
  expect(existsSync(path)).toBe(false)
})
