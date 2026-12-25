import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { Database } from 'bun:sqlite'
import { generateKeyPairSync, sign } from 'node:crypto'
import { createCloudSync } from '../../src/cloud/cloudSync'
import type { CloudConnection } from '../../src/cloud/connection'
import { CloudAuthError, CloudDeniedError, createFirestoreRemote, type RemoteRecord } from '../../src/cloud/firestoreRemote'
import { dispatchMessage, fingerprintOf } from '../../src/cloud/remoteDispatch'
import { createDatabase } from '../../src/db/database'
import * as todoRepo from '../../src/db/todoRepo'

// 本物のルールと REST API での確認。`bun run test:firebase` で走る(Java が要る)。
// ふつうの `bun test` ではエミュレータが無いので飛ばす。
const FIRESTORE = process.env.FIRESTORE_EMULATOR_HOST
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST
const PROJECT = 'demo-dot-connect'
const documents = `http://${FIRESTORE}/v1/projects/${PROJECT}/databases/(default)/documents`

async function signUp(email: string, verified = true): Promise<CloudConnection & { idToken: string }> {
  const claims = JSON.stringify({ sub: email, email, email_verified: verified })
  const res = await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=fake-key`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      requestUri: 'http://localhost', returnSecureToken: true, returnIdpCredential: true,
      postBody: new URLSearchParams({ providerId: 'google.com', id_token: claims }).toString(),
    }),
  })
  const json = (await res.json()) as { localId: string; refreshToken: string; idToken: string }
  return { projectId: PROJECT, apiKey: 'fake-key', uid: json.localId, email, refreshToken: json.refreshToken, idToken: json.idToken }
}

// "Bearer owner" はエミュレータの管理者。コンソールでの登録に当たる。
async function allow(email: string): Promise<void> {
  const res = await fetch(`${documents}/allowedUsers/${email}`, {
    method: 'PATCH', headers: { authorization: 'Bearer owner', 'content-type': 'application/json' }, body: '{"fields":{}}',
  })
  if (!res.ok) throw new Error(await res.text())
}

function record(syncId: string, overrides: Partial<RemoteRecord> = {}): RemoteRecord {
  return { syncId, kind: 'todo', deleted: false, editedAt: Date.now(), data: { title: syncId, n: 1, none: null, flag: true }, ...overrides }
}

describe.skipIf(!FIRESTORE || !AUTH)('Firestore エミュレータ', () => {
  let me: Awaited<ReturnType<typeof signUp>>
  beforeAll(async () => {
    me = await signUp('me@example.com')
    await allow('me@example.com')
  })
  beforeEach(async () => {
    await fetch(`http://${FIRESTORE}/emulator/v1/projects/${PROJECT}/databases/(default)/documents/users`, { method: 'DELETE', headers: { authorization: 'Bearer owner' } })
    await fetch(`http://${FIRESTORE}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' })
    await allow('me@example.com')
  })

  test('書いたものがそのまま読め、以後は変更分だけ読む', async () => {
    const remote = createFirestoreRemote(me)
    const records = Array.from({ length: 350 }, (_, i) => record(`r${i}`))
    expect((await remote.push(records)).size).toBe(350)
    const first = await remote.pull(null)
    // 同じ syncedAt が並んでも、ページをまたいで抜けも重複もない。
    expect(new Set(first.records.map((r) => r.syncId)).size).toBe(350)
    expect(first.records).toHaveLength(350)
    expect(first.records.find((r) => r.syncId === 'r7')).toEqual(records[7]!)
    // 重ねて読む 10 秒を過ぎた後の cursor なら、何も返らない。
    const later = new Date(Date.parse(first.cursor) + 11_000).toISOString()
    expect((await remote.pull(later)).records).toEqual([])
  })

  test('古い編集は拒否し、同じ束の他の件は通す', async () => {
    const remote = createFirestoreRemote(me)
    const now = Date.now()
    await remote.push([record('a', { editedAt: now })])
    const accepted = await remote.push([record('a', { editedAt: now - 1, data: { title: 'stale' } }), record('b')])
    expect([...accepted]).toEqual(['b'])
    expect((await remote.pull(null)).records.find((r) => r.syncId === 'a')?.data.title).toBe('a')
  })

  test('未来の時刻・知らない種類・種類の変更は拒否する', async () => {
    const remote = createFirestoreRemote(me)
    await remote.push([record('a')])
    const accepted = await remote.push([
      record('future', { editedAt: Date.now() + 3_600_000 }),
      record('x', { kind: 'other' }),
      record('a', { kind: 'label', editedAt: Date.now() + 1000 }),
    ])
    expect(accepted.size).toBe(0)
  })

  test('許可していないアカウントと、メール未確認のアカウントは読み書きできない', async () => {
    const stranger = createFirestoreRemote(await signUp('stranger@example.com'))
    await expect(stranger.pull(null)).rejects.toBeInstanceOf(CloudDeniedError)
    expect((await stranger.push([record('a')])).size).toBe(0)
  })

  test('許可されたアカウントでも、他人の領域・許可リスト・物理削除・未ログインは拒否する', async () => {
    await createFirestoreRemote(me).push([record('a')])
    const headers = { authorization: `Bearer ${me.idToken}`, 'content-type': 'application/json' }
    const status = async (path: string, init: RequestInit) => (await fetch(`${documents}/${path}`, init)).status
    expect(await status(`users/${me.uid}/records/a`, { headers })).toBe(200)
    expect(await status(`users/${me.uid}/records/a`, {})).toBe(403)
    expect(await status(`users/${me.uid}/records/a`, { method: 'DELETE', headers })).toBe(403)
    expect(await status('users/someone/records/a', { headers })).toBe(403)
    expect(await status('allowedUsers/evil@example.com', { method: 'PATCH', headers, body: '{"fields":{}}' })).toBe(403)
    expect(await status('allowedUsers/me@example.com', { headers })).toBe(403)
  })

  test('失効したトークンは、ログインし直しが要るエラーになる', async () => {
    await expect(createFirestoreRemote({ ...me, refreshToken: 'broken' }).pull(null)).rejects.toBeInstanceOf(CloudAuthError)
  })

  describe('2台の間の同期', () => {
    const databases: Database[] = []
    afterAll(() => databases.forEach((d) => d.close()))

    async function machine() {
      const db = createDatabase(':memory:')
      databases.push(db)
      const sync = createCloudSync(db)
      const code = `dc1.${Buffer.from(JSON.stringify(me)).toString('base64url')}`
      return { db, sync, connect: () => sync.connect(code) }
    }

    test('作成・編集・削除が往復する', async () => {
      const a = await machine()
      const b = await machine()
      const todo = todoRepo.create(a.db, { title: 'from a', urgency: 4 })
      expect((await a.connect()).error).toBeNull()
      expect((await b.connect()).error).toBeNull()
      expect(todoRepo.listAll(b.db)).toMatchObject([{ title: 'from a', urgency: 4 }])

      todoRepo.update(b.db, todoRepo.listAll(b.db)[0]!.id, { title: 'edited on b' })
      await b.sync.syncNow()
      await a.sync.syncNow()
      expect(todoRepo.getById(a.db, todo.id)?.title).toBe('edited on b')

      todoRepo.remove(a.db, todo.id)
      await a.sync.syncNow()
      await b.sync.syncNow()
      expect(todoRepo.listAll(b.db)).toEqual([])
    })

    test('スマホの投入依頼は、端末を信頼した後だけ通り、結果がクラウドに戻る', async () => {
      const mac = await machine()
      const dispatched: number[] = []
      mac.sync.onDispatchRequest(async (id) => {
        dispatched.push(id)
        return null
      })
      const todo = todoRepo.create(mac.db, { title: 'run me' })
      await mac.connect()
      const phone = createFirestoreRemote(me)
      const todoSyncId = (await phone.pull(null)).records.find((r) => r.kind === 'todo')!.syncId
      const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
      const deviceId = fingerprintOf(publicKey)
      const ask = async (requestId: string) => {
        const request = { todoId: todoSyncId, deviceId, requestedAt: Date.now() }
        const signature = sign('sha256', Buffer.from(dispatchMessage({ ...request, requestId })), { key: pair.privateKey, dsaEncoding: 'der' })
        const data = { ...request, signature: signature.toString('base64'), state: 'requested', message: null, handledAt: null }
        expect((await phone.push([{ syncId: requestId, kind: 'dispatch', deleted: false, editedAt: Date.now(), data }])).size).toBe(1)
        await mac.sync.syncNow()
        await Bun.sleep(20)
        await mac.sync.syncNow()
        return (await phone.pull(null)).records.find((r) => r.syncId === requestId)!.data
      }
      const device = { name: 'Pixel', publicKey, createdAt: '2026-12-25 00:00:00', trusted: false }
      expect((await phone.push([{ syncId: `device-${deviceId}`, kind: 'device', deleted: false, editedAt: Date.now(), data: device }])).size).toBe(1)

      expect(await ask('dispatch-before-trust')).toMatchObject({ state: 'failed' })
      expect(dispatched).toEqual([])
      mac.sync.setDeviceTrusted(deviceId, true)
      expect(await ask('dispatch-after-trust')).toMatchObject({ state: 'done', message: null })
      expect(dispatched).toEqual([todo.id])
      expect((await phone.pull(null)).records.find((r) => r.kind === 'device')!.data.trusted).toBe(true)
    })
  })
})
