import { beforeEach, describe, expect, test } from 'bun:test'
import type { Database } from 'bun:sqlite'
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { createCloudSync, type CloudSync } from '../../src/cloud/cloudSync'
import { deviceCode, dispatchMessage, fingerprintOf, REQUEST_TTL_MS } from '../../src/cloud/remoteDispatch'
import { createDatabase } from '../../src/db/database'
import * as todoRepo from '../../src/db/todoRepo'
import { BadRequestError } from '../../src/services/errors'
import fixture from '../fixtures/dispatch-signature.json'
import { FakeCloud, connectionCode } from './fakeCloud'

interface Phone {
  readonly privateKey: KeyObject
  readonly publicKey: string
  readonly fingerprint: string
}

let cloud: FakeCloud
let db: Database
let sync: CloudSync
let clock: number
let dispatched: number[]
let failWith: Error | null
let phone: Phone
let todoSyncId: string
let todoId: number
let requests = 0

function newPhone(): Phone {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  return { privateKey: pair.privateKey, publicKey, fingerprint: fingerprintOf(publicKey) }
}

function register(device: Phone, name = 'Pixel'): void {
  cloud.put({
    syncId: `device-${device.fingerprint}`, kind: 'device', deleted: false, editedAt: (clock += 1000),
    data: { name, publicKey: device.publicKey, createdAt: '2026-12-25 00:00:00', trusted: false },
  })
}

/** スマホが書く投入依頼。overrides は署名した後に差し替える(= 改ざん)。 */
function request(device: Phone, signed: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}): string {
  const requestId = `dispatch-request${String(++requests).padStart(4, '0')}`
  const body = { todoId: todoSyncId, deviceId: device.fingerprint, requestedAt: clock, ...signed }
  const message = dispatchMessage({ ...body, requestId } as Parameters<typeof dispatchMessage>[0])
  const signature = sign('sha256', Buffer.from(message), { key: device.privateKey, dsaEncoding: 'der' }).toString('base64')
  cloud.put({
    syncId: requestId, kind: 'dispatch', deleted: false, editedAt: (clock += 1000),
    data: { ...body, signature, state: 'requested', message: null, handledAt: null, ...overrides },
  })
  return requestId
}

/** 受け取り → 投入 → 結果の送信まで。 */
async function settle(): Promise<void> {
  await sync.syncNow()
  await Bun.sleep(5)
  await sync.syncNow()
}

function result(requestId: string): { state: unknown; message: unknown } {
  const { state, message } = cloud.docs.get(requestId)!.data
  return { state, message }
}

beforeEach(async () => {
  clock = Date.now() + 60_000
  cloud = new FakeCloud()
  db = createDatabase(':memory:')
  dispatched = []
  failWith = null
  sync = createCloudSync(db, { createRemote: () => cloud, now: () => (clock += 1000) })
  sync.onDispatchRequest(async (id) => {
    if (failWith) throw failWith
    dispatched.push(id)
    return null
  })
  todoId = todoRepo.create(db, { title: 'T' }).id
  await sync.connect(connectionCode())
  todoSyncId = cloud.only('todo').syncId
  phone = newPhone()
  register(phone)
  await sync.syncNow()
})

describe('端末の登録', () => {
  test('届いた端末は未承認で、確認コードと一緒に見える', () => {
    expect(sync.status().devices).toEqual([
      { fingerprint: phone.fingerprint, code: deviceCode(phone.fingerprint), name: 'Pixel', trusted: false },
    ])
  })

  test('承認と取り消しは、表示用にクラウドへも伝える', async () => {
    sync.setDeviceTrusted(phone.fingerprint, true)
    await sync.syncNow()
    expect(cloud.only('device').data.trusted).toBe(true)
    sync.setDeviceTrusted(phone.fingerprint, false)
    await sync.syncNow()
    expect(cloud.only('device').data.trusted).toBe(false)
    expect(() => sync.setDeviceTrusted('f'.repeat(64), true)).toThrow('端末が見つかりません')
  })

  test('クラウド側で「信頼済み」と書き換えても信頼されず、表示も戻す', async () => {
    const record = cloud.only('device')
    cloud.put({ ...record, editedAt: (clock += 1000), data: { ...record.data, trusted: true } })
    const id = request(phone)
    await settle()
    expect(sync.status().devices[0]!.trusted).toBe(false)
    expect(dispatched).toEqual([])
    expect(result(id).state).toBe('failed')
    expect(cloud.only('device').data.trusted).toBe(false)
  })

  test('文書 ID と鍵が合わない登録、承認後の名前の変更は受け付けない', async () => {
    const other = newPhone()
    cloud.put({
      syncId: `device-${phone.fingerprint.replace(/^./, (c) => (c === '0' ? '1' : '0'))}`, kind: 'device', deleted: false,
      editedAt: (clock += 1000), data: { name: 'x', publicKey: other.publicKey, createdAt: '', trusted: false },
    })
    sync.setDeviceTrusted(phone.fingerprint, true)
    await sync.syncNow()
    register(phone, 'renamed')
    await sync.syncNow()
    expect(sync.status().devices.map((d) => d.name)).toEqual(['Pixel'])
  })
})

describe('投入依頼', () => {
  beforeEach(() => {
    sync.setDeviceTrusted(phone.fingerprint, true)
  })

  test('信頼した端末の署名つき依頼を、一度だけ投入して結果を返す', async () => {
    const id = request(phone)
    await settle()
    expect(dispatched).toEqual([todoId])
    expect(result(id)).toEqual({ state: 'done', message: null })
    expect(sync.status().pending).toBe(0)

    // 同じ依頼を「未処理」に書き戻しても投入せず、結果を戻す。
    const record = cloud.docs.get(id)!
    cloud.put({ ...record, editedAt: (clock += 1000), data: { ...record.data, state: 'requested' } })
    await settle()
    expect(dispatched).toEqual([todoId])
    expect(result(id).state).toBe('done')
  })

  test('スマホで作ったばかりの TODO も、同じ回に届けば投入できる', async () => {
    cloud.put({
      syncId: 'phone-todo', kind: 'todo', deleted: false, editedAt: (clock += 1000),
      data: {
        title: 'new', description: '', milestoneId: null, status: 'open', urgency: 1, importance: 1, dueDate: null, scheduledStart: null,
        scheduledEnd: null, completedAt: null, completedMilestoneId: null, createdAt: '2026-12-25 00:00:00',
      },
    })
    request(phone, { todoId: 'phone-todo' })
    await settle()
    expect(dispatched.length).toBe(1)
  })

  test('信頼していない端末、信頼を取り消した端末の依頼は投入しない', async () => {
    const stranger = newPhone()
    register(stranger)
    const fromStranger = request(stranger)
    sync.setDeviceTrusted(phone.fingerprint, false)
    const afterRevoke = request(phone)
    await settle()
    expect(dispatched).toEqual([])
    expect(result(fromStranger).message).toContain('信頼されていません')
    expect(result(afterRevoke).state).toBe('failed')
  })

  test('他の鍵での署名、署名後の書き換え、他の依頼の署名の流用は通らない', async () => {
    const stranger = newPhone()
    const forged = request(stranger, { deviceId: phone.fingerprint })
    const other = todoRepo.create(db, { title: 'other' })
    await sync.syncNow()
    const otherSyncId = cloud.all('todo').find((t) => t.data.title === 'other')!.syncId
    const retargeted = request(phone, {}, { todoId: otherSyncId })
    const original = request(phone)
    const copied = 'dispatch-copied000001'
    cloud.put({ ...cloud.docs.get(original)!, syncId: copied, editedAt: (clock += 1000) })
    await settle()
    expect(dispatched).toEqual([todoId])
    expect(other.id).not.toBe(todoId)
    for (const id of [forged, retargeted, copied]) expect(result(id)).toEqual({ state: 'failed', message: '署名を確認できませんでした' })
  })

  test('古い依頼と、未来の時刻の依頼は投入しない', async () => {
    const old = request(phone, { requestedAt: clock - REQUEST_TTL_MS - 60_000 })
    const future = request(phone, { requestedAt: clock + 60 * 60_000 })
    await settle()
    expect(dispatched).toEqual([])
    expect(result(old).message).toContain('時間が経ちすぎた')
    expect(result(future).state).toBe('failed')
  })

  test('投入できない TODO は理由を返す', async () => {
    const missing = request(phone, { todoId: 'no-such-todo' })
    todoRepo.update(db, todoId, { dispatchMode: 'self' })
    const self = request(phone)
    await settle()
    todoRepo.update(db, todoId, { dispatchMode: 'herdr' })
    failWith = new BadRequestError('workspacePath を設定してください')
    const noPath = request(phone)
    await settle()
    failWith = new Error('/Users/someone/secret: ENOENT')
    const crashed = request(phone)
    await settle()
    expect(dispatched).toEqual([])
    expect(result(missing).message).toBe('この TODO は Mac にありません')
    expect(result(self).message).toContain('自分でやる')
    expect(result(noPath).message).toBe('workspacePath を設定してください')
    // 想定していない失敗の中身(パスなど)は、クラウドに載せない。
    expect(result(crashed).message).toBe('投入に失敗しました。Mac のログを確認してください')
  })

  test('投入の途中でサーバーが止まった依頼は、やり直さず失敗にする', async () => {
    let release = (): void => {}
    sync.onDispatchRequest(() => new Promise((resolve) => (release = () => resolve(null))))
    const id = request(phone)
    await sync.syncNow()
    sync.stop()
    const restarted = createCloudSync(db, { createRemote: () => cloud, now: () => (clock += 1000) })
    restarted.onDispatchRequest(async (todo) => {
      dispatched.push(todo)
      return null
    })
    await restarted.syncNow()
    expect(dispatched).toEqual([])
    expect(result(id).message).toContain('途中で止まった')
    release()
  })
})

// Android 側(RecordsTest.kt)も同じ見本を読む。署名の対象と形式がずれたら落ちる。
test('見本の署名(Android と共通)を検証できる', async () => {
  expect(dispatchMessage(fixture)).toBe(fixture.message)
  expect(fingerprintOf(fixture.publicKey)).toBe(fixture.deviceId)
  expect(deviceCode(fixture.deviceId)).toBe(fixture.code)
  cloud.put({
    syncId: `device-${fixture.deviceId}`, kind: 'device', deleted: false, editedAt: (clock += 1000),
    data: { name: 'fixture', publicKey: fixture.publicKey, createdAt: '', trusted: false },
  })
  await sync.syncNow()
  sync.setDeviceTrusted(fixture.deviceId, true)
  // 時刻だけは今に合わせられない(署名済み)ので、Mac の時計を見本に合わせる。
  clock = fixture.requestedAt
  const data = { todoId: fixture.todoId, deviceId: fixture.deviceId, requestedAt: fixture.requestedAt, signature: fixture.signature, state: 'requested' }
  cloud.put({ syncId: fixture.requestId, kind: 'dispatch', deleted: false, editedAt: clock, data })
  cloud.put({ syncId: 'dispatch-fixture00002', kind: 'dispatch', deleted: false, editedAt: clock, data })
  await settle()
  // 署名が通って初めて「TODO が無い」まで進む。
  expect(result(fixture.requestId).message).toBe('この TODO は Mac にありません')
  expect(result('dispatch-fixture00002').message).toBe('署名を確認できませんでした')
})
