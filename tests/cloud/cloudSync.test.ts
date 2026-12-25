import { beforeEach, describe, expect, test } from 'bun:test'
import type { Database } from 'bun:sqlite'
import { createCloudSync, type CloudSync } from '../../src/cloud/cloudSync'
import { CloudAuthError, type RemoteRecord } from '../../src/cloud/firestoreRemote'
import * as appSettingsRepo from '../../src/db/appSettingsRepo'
import { createDatabase } from '../../src/db/database'
import * as dayListRepo from '../../src/db/dayListRepo'
import * as labelRepo from '../../src/db/labelRepo'
import * as milestoneRepo from '../../src/db/milestoneRepo'
import * as todoCommentRepo from '../../src/db/todoCommentRepo'
import * as todoPullRequestRepo from '../../src/db/todoPullRequestRepo'
import * as todoRepo from '../../src/db/todoRepo'
import { FakeCloud, connectionCode } from './fakeCloud'

let cloud: FakeCloud
let db: Database
let sync: CloudSync
// 実時刻より先に置く: 行の created_at(実時刻)より後の編集として扱われる。
let clock: number

function open(database: Database): CloudSync {
  return createCloudSync(database, { createRemote: () => cloud, now: () => (clock += 1000) })
}

beforeEach(() => {
  clock = Date.now() + 60_000
  cloud = new FakeCloud()
  db = createDatabase(':memory:')
  sync = open(db)
})

/** スマホ側の編集。 */
function editOnPhone(record: RemoteRecord, data: Record<string, unknown>, editedAt = (clock += 1000)): boolean {
  return cloud.put({ ...record, data: { ...record.data, ...data }, editedAt })
}

function newOnPhone(syncId: string, kind: string, data: Record<string, unknown>): void {
  cloud.put({ syncId, kind, deleted: false, editedAt: (clock += 1000), data })
}

const NEW_TODO = {
  title: 'from phone', description: '', milestoneId: null, status: 'open', urgency: 1, importance: 1, dueDate: null,
  scheduledStart: null, scheduledEnd: null, completedAt: null, completedMilestoneId: null, createdAt: '2026-12-01 00:00:00',
}

describe('手元 → クラウド', () => {
  test('接続前からある全種類を、関係を保って送る', async () => {
    const label = labelRepo.create(db, { name: '仕事' })
    const milestone = milestoneRepo.create(db, { title: 'M', startDate: '2026-12-01', targetDate: '2026-12-31', labelId: label.id })
    const todo = todoRepo.create(db, { title: 'T', milestoneId: milestone.id, urgency: 5 })
    todoCommentRepo.create(db, { todoId: todo.id, body: 'log' })
    todoPullRequestRepo.create(db, { todoId: todo.id, url: 'https://github.com/o/r/pull/1', owner: 'o', repo: 'r', number: 1 })
    dayListRepo.put(db, '2026-12-23', todo.id, 'manual')

    const status = await sync.connect(connectionCode())

    expect(status).toMatchObject({ connected: true, error: null, pending: 0, projectId: 'demo-test' })
    const remoteTodo = cloud.only('todo')
    expect(remoteTodo.data).toMatchObject({ title: 'T', urgency: 5, milestoneId: cloud.only('milestone').syncId })
    expect(cloud.only('milestone').data.labelId).toBe(cloud.only('label').syncId)
    for (const kind of ['comment', 'pullRequest', 'day']) expect(cloud.only(kind).data.todoId).toBe(remoteTodo.syncId)
    expect(cloud.only('day').syncId).toBe(`day-2026-12-23-${remoteTodo.syncId}`)
  })

  test('Mac の中だけの情報は送らない', async () => {
    const todo = todoRepo.create(db, { title: 'T', workspacePath: '/Users/me/secret', additionalWorkspacePaths: ['/Users/me/other'], model: 'opus' })
    todoRepo.markDispatched(db, todo.id, { herdrWorkspaceId: 'w-secret', herdrTabId: 't', herdrPaneId: 'p' })
    await sync.connect(connectionCode())
    expect(JSON.stringify([...cloud.docs.values()])).not.toMatch(/secret|\/Users|opus/)
  })

  test('変わっていないものは送り直さない(セッション状態の変化も数えない)', async () => {
    const todo = todoRepo.create(db, { title: 'T' })
    await sync.connect(connectionCode())
    cloud.pushed = []
    todoRepo.updateSessionState(db, todo.id, 'working')
    await sync.syncNow()
    expect(cloud.pushed).toEqual([])
  })

  test('削除はカスケードで消えた子も含めて伝わる', async () => {
    const todo = todoRepo.create(db, { title: 'T' })
    todoCommentRepo.create(db, { todoId: todo.id, body: 'log' })
    await sync.connect(connectionCode())
    todoRepo.remove(db, todo.id)
    await sync.syncNow()
    expect(cloud.all('todo')).toEqual([])
    expect(cloud.all('comment')).toEqual([])
    expect(cloud.docs.size).toBe(2)
  })

  test('オフライン中の編集は、つながったときに送る', async () => {
    const todo = todoRepo.create(db, { title: 'T' })
    await sync.connect(connectionCode())
    cloud.offline = true
    todoRepo.update(db, todo.id, { title: 'offline edit' })
    expect(await sync.syncNow()).toMatchObject({ pending: 1, error: 'Firebase に接続できません' })
    cloud.offline = false
    expect(await sync.syncNow()).toMatchObject({ pending: 0, error: null })
    expect(cloud.only('todo').data.title).toBe('offline edit')
  })

  test('送信中に編集されたものは、次の同期で送る', async () => {
    const todo = todoRepo.create(db, { title: 'v1' })
    cloud.beforePush = () => {
      cloud.beforePush = null
      todoRepo.update(db, todo.id, { title: 'v2' })
    }
    await sync.connect(connectionCode())
    expect(cloud.only('todo').data.title).toBe('v1')
    await sync.syncNow()
    expect(cloud.only('todo').data.title).toBe('v2')
  })
})

describe('クラウド → 手元', () => {
  test('スマホで作った TODO とリストの行が、番号を付けて入る', async () => {
    todoRepo.create(db, { title: 'local' })
    await sync.connect(connectionCode())
    newOnPhone('day-2026-12-23-phone1', 'day', { day: '2026-12-23', todoId: 'phone1', position: 0, source: 'manual', removed: false })
    newOnPhone('phone1', 'todo', NEW_TODO)
    let applied = 0
    sync.onApplied(() => applied++)
    cloud.pushed = []
    await sync.syncNow()

    const todo = todoRepo.listAll(db).find((t) => t.title === 'from phone')!
    expect(todo).toMatchObject({ id: 2, status: 'open', workspacePath: null })
    expect(dayListRepo.listEntries(db, '2026-12-23')).toEqual([{ todoId: 2, source: 'manual', removed: false }])
    expect(applied).toBe(1)
    // 取り込んだものを送り返さない。
    await sync.syncNow()
    expect(cloud.pushed).toEqual([])
    expect(applied).toBe(1)
  })

  test('スマホで完了にすると Mac でも完了になり、セッションの紐付けと作業ディレクトリは残る', async () => {
    const todo = todoRepo.create(db, { title: 'T', workspacePath: '/w' })
    todoRepo.markDispatched(db, todo.id, { herdrWorkspaceId: 'w1', herdrTabId: 't1', herdrPaneId: 'p1' })
    await sync.connect(connectionCode())
    editOnPhone(cloud.only('todo'), { status: 'done', completedAt: '2026-12-23 01:02:03' })
    await sync.syncNow()
    expect(todoRepo.getById(db, todo.id)).toMatchObject({
      status: 'done', completedAt: '2026-12-23 01:02:03', herdrPaneId: 'p1', sessionState: 'idle', workspacePath: '/w',
    })
  })

  test('同期前に消えたマイルストーンの完了履歴を、スマホの編集で失わない', async () => {
    const milestone = milestoneRepo.create(db, { title: 'M', startDate: '2026-12-01', targetDate: '2026-12-31' })
    const todo = todoRepo.create(db, { title: 'T', milestoneId: milestone.id })
    todoRepo.complete(db, todo.id)
    milestoneRepo.remove(db, milestone.id)
    await sync.connect(connectionCode())
    editOnPhone(cloud.only('todo'), { title: 'renamed' })
    await sync.syncNow()
    expect(todoRepo.getById(db, todo.id)).toMatchObject({ title: 'renamed', completedMilestoneId: milestone.id })
  })

  test('不正なレコードと参照先の無いレコードは飛ばし、残りは取り込む', async () => {
    await sync.connect(connectionCode())
    newOnPhone('bad', 'todo', { ...NEW_TODO, urgency: 99 })
    newOnPhone('orphan', 'comment', { todoId: 'nowhere', body: 'x', createdAt: '2026-12-01 00:00:00' })
    newOnPhone('unknown', 'mystery', {})
    newOnPhone('good', 'todo', { ...NEW_TODO, title: 'good' })
    expect((await sync.syncNow()).error).toBeNull()
    expect(todoRepo.listAll(db).map((t) => t.title)).toEqual(['good'])
  })

  test('同名のラベルが別々に作られていたら番号を付けて取り込む', async () => {
    await sync.connect(connectionCode())
    labelRepo.create(db, { name: '仕事' })
    newOnPhone('l1', 'label', { name: '仕事', color: '#112233', createdAt: '2026-12-01 00:00:00' })
    await sync.syncNow()
    expect(labelRepo.listAll(db).map((l) => l.name).sort()).toEqual(['仕事', '仕事 (2)'])
  })
})

describe('両側で編集したとき', () => {
  test('後から編集した方が残る', async () => {
    const todo = todoRepo.create(db, { title: 'base' })
    await sync.connect(connectionCode())
    cloud.offline = true
    todoRepo.update(db, todo.id, { title: 'mac' })
    await sync.syncNow()
    cloud.offline = false
    editOnPhone(cloud.only('todo'), { title: 'phone (later)' })
    await sync.syncNow()
    expect(todoRepo.getById(db, todo.id)?.title).toBe('phone (later)')

    const phoneTime = (clock += 1000)
    todoRepo.update(db, todo.id, { title: 'mac (later)' })
    cloud.offline = true
    await sync.syncNow()
    cloud.offline = false
    editOnPhone(cloud.only('todo'), { title: 'phone (earlier)' }, phoneTime)
    await sync.syncNow()
    expect(cloud.only('todo').data.title).toBe('mac (later)')
    expect(todoRepo.getById(db, todo.id)?.title).toBe('mac (later)')
  })

  test('同じ時刻の編集は、クラウドに残った方にそろう', async () => {
    const todo = todoRepo.create(db, { title: 'T' })
    await sync.connect(connectionCode())
    const pushed = cloud.only('todo')

    // Mac が送った後に、スマホが同じ時刻で書いた → クラウドにあるスマホ側。
    expect(editOnPhone(pushed, { title: 'phone' }, pushed.editedAt)).toBe(true)
    await sync.syncNow()
    expect(todoRepo.getById(db, todo.id)?.title).toBe('phone')
    expect(sync.status().pending).toBe(0)

    // スマホが先に書き、Mac の未送信の編集が同じ時刻 → Mac が送って上書きする。
    // 次の同期は、手元の編集に clock + 1000 の時刻を付ける。
    todoRepo.update(db, todo.id, { title: 'mac' })
    expect(editOnPhone(cloud.only('todo'), { title: 'phone again' }, clock + 1000)).toBe(true)
    await sync.syncNow()
    expect(cloud.only('todo').data.title).toBe('mac')
    expect(todoRepo.getById(db, todo.id)?.title).toBe('mac')
    expect(sync.status()).toMatchObject({ pending: 0, error: null })
  })

  test('取り込み済みの内容をもう一度読んでも、変更として知らせない', async () => {
    await sync.connect(connectionCode())
    let applied = 0
    sync.onApplied(() => applied++)
    // extra は Mac で表せない項目。内容の指紋がクラウドと手元で一致しない。
    newOnPhone('p1', 'todo', { ...NEW_TODO, extra: 'only on phone' })
    await sync.syncNow()
    cloud.put({ ...cloud.docs.get('p1')! })
    await sync.syncNow()
    expect(applied).toBe(1)
    expect(sync.status().pending).toBe(0)
  })

  test('読んだ直後に相手が更新して拒否されても、次の同期でそろう', async () => {
    const todo = todoRepo.create(db, { title: 'base' })
    await sync.connect(connectionCode())
    todoRepo.update(db, todo.id, { title: 'mac' })
    cloud.beforePush = () => {
      cloud.beforePush = null
      editOnPhone(cloud.only('todo'), { title: 'phone' })
    }
    expect((await sync.syncNow()).error).toContain('1件を送れませんでした')
    expect(await sync.syncNow()).toMatchObject({ error: null, pending: 0 })
    expect(todoRepo.getById(db, todo.id)?.title).toBe('phone')
  })

  test('リストから外してまた足しても、同じ1件のまま', async () => {
    const todo = todoRepo.create(db, { title: 'T' })
    await sync.connect(connectionCode())
    dayListRepo.put(db, '2026-12-23', todo.id, 'manual')
    const syncId = cloud.only('todo').syncId
    newOnPhone(`day-2026-12-23-${syncId}`, 'day', { day: '2026-12-23', todoId: syncId, position: 3, source: 'manual', removed: true })
    clock += 5000
    await sync.syncNow()
    expect(cloud.all('day')).toHaveLength(1)
    expect(dayListRepo.listEntries(db, '2026-12-23')).toHaveLength(1)
  })
})

describe('接続の管理', () => {
  test('同期前のバックアップに戻してつなぎ直しても重複せず、新しい内容が残る', async () => {
    const todo = todoRepo.create(db, { title: 'old' })
    const backup = db.serialize()
    await sync.connect(connectionCode())
    todoRepo.update(db, todo.id, { title: 'new' })
    await sync.syncNow()

    const { Database } = await import('bun:sqlite')
    const restored = Database.deserialize(backup)
    await open(restored).connect(connectionCode())
    expect(cloud.all('todo')).toHaveLength(1)
    expect(todoRepo.listAll(restored).map((t) => t.title)).toEqual(['new'])
  })

  test('外してつなぎ直すと、間の変更だけを送る', async () => {
    todoRepo.create(db, { title: 'a' })
    await sync.connect(connectionCode())
    expect(await sync.disconnect()).toMatchObject({ connected: false, projectId: null })
    todoRepo.create(db, { title: 'b' })
    cloud.pushed = []
    await sync.connect(connectionCode())
    expect(cloud.pushed.map((r) => r.data.title)).toEqual(['b'])
  })

  test('別のアカウントにつなぐと全件を送り直す', async () => {
    todoRepo.create(db, { title: 'a' })
    await sync.connect(connectionCode())
    cloud = new FakeCloud()
    await sync.connect(connectionCode({ uid: 'user2' }))
    expect(cloud.only('todo').data.title).toBe('a')
  })

  test('確認に失敗したコードは保存しない', async () => {
    cloud.offline = true
    await expect(sync.connect(connectionCode())).rejects.toThrow('Firebase に接続できません')
    expect(sync.status().connected).toBe(false)
    expect(appSettingsRepo.get(db, 'cloud_connection')).toBeNull()
  })

  test('壊れたコードのエラーに中身を出さない', async () => {
    const err = await sync.connect(connectionCode({ projectId: 'evil.example.com/' })).catch((e: Error) => e)
    expect((err as Error).message).toContain('接続コードの形式')
    expect((err as Error).message).not.toContain('secret-token')
  })

  test('認証が失効したら通信をやめ、接続し直すまで手元の変更をためる', async () => {
    const todo = todoRepo.create(db, { title: 'a' })
    await sync.connect(connectionCode())
    let calls = 0
    const pull = cloud.pull.bind(cloud)
    cloud.pull = async () => {
      calls++
      throw new CloudAuthError('失効')
    }
    todoRepo.update(db, todo.id, { title: 'b' })
    await sync.syncNow()
    await sync.syncNow()
    expect(calls).toBe(1)
    expect(sync.status()).toMatchObject({ error: '失効', pending: 1 })
    cloud.pull = pull
    expect(await sync.connect(connectionCode())).toMatchObject({ error: null, pending: 0 })
  })

  test('未接続なら台帳にも触らない', async () => {
    todoRepo.create(db, { title: 'a' })
    sync.start()
    sync.notifyLocalChange()
    await sync.syncNow()
    expect(db.query('SELECT COUNT(*) AS n FROM sync_records').get()).toEqual({ n: 0 })
    sync.stop()
  })

  test('手元の変更の知らせで、間隔を待たずに送る', async () => {
    const fast = createCloudSync(db, { createRemote: () => cloud, localChangeDelayMs: 1, intervalMs: 60_000 })
    await fast.connect(connectionCode())
    fast.start()
    await fast.syncNow()
    todoRepo.create(db, { title: 'quick' })
    fast.notifyLocalChange()
    await Bun.sleep(50)
    expect(cloud.only('todo').data.title).toBe('quick')
    fast.stop()
  })
})
