import { describe, expect, test } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import { createCloudSync } from '../../src/cloud/cloudSync'
import { fingerprintOf } from '../../src/cloud/remoteDispatch'
import { createDatabase } from '../../src/db/database'
import { FakeCloud, connectionCode } from '../cloud/fakeCloud'
import { createTestApp, readJson } from './testApp'

function setup() {
  const db = createDatabase(':memory:')
  const cloud = new FakeCloud()
  const cloudSync = createCloudSync(db, { createRemote: () => cloud })
  return { cloud, ...createTestApp({ db, cloudSync }) }
}

function post(path: string, body?: unknown): [string, RequestInit] {
  return [path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }]
}

describe('/api/cloud-sync', () => {
  test('接続・状態・切断。応答にトークンを含めない', async () => {
    const { app } = setup()
    expect((await readJson(await app.request('/api/cloud-sync'))).data).toMatchObject({ connected: false })
    const res = await app.request(...post('/api/cloud-sync/connect', { code: connectionCode() }))
    expect(res.status).toBe(200)
    const body = await res.text()
    expect(JSON.parse(body).data).toMatchObject({ connected: true, projectId: 'demo-test', email: 'me@example.com' })
    expect(body).not.toContain('secret-token')
    expect((await readJson(await app.request(...post('/api/cloud-sync/disconnect')))).data.connected).toBe(false)
  })

  test('不正なコードは 400、つながらなければ 409', async () => {
    const { app, cloud } = setup()
    expect((await app.request(...post('/api/cloud-sync/connect', { code: 'nope' }))).status).toBe(400)
    cloud.offline = true
    expect((await app.request(...post('/api/cloud-sync/connect', { code: connectionCode() }))).status).toBe(409)
  })

  test('API トークンからは使えない', async () => {
    const { app } = createTestApp({ apiToken: 'token' })
    const res = await app.request('/api/cloud-sync', { headers: { authorization: 'Bearer token' } })
    expect(res.status).toBe(403)
  })

  test('端末の信頼と取り消し。知らない端末は 404', async () => {
    const { app, cloud } = setup()
    await app.request(...post('/api/cloud-sync/connect', { code: connectionCode() }))
    const publicKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
    const fingerprint = fingerprintOf(publicKey)
    cloud.put({ syncId: `device-${fingerprint}`, kind: 'device', deleted: false, editedAt: Date.now(), data: { name: 'Pixel', publicKey, createdAt: '', trusted: false } })
    expect((await readJson(await app.request(...post('/api/cloud-sync/run')))).data.devices).toMatchObject([{ fingerprint, name: 'Pixel', trusted: false }])
    expect((await readJson(await app.request(...post(`/api/cloud-sync/devices/${fingerprint}/trust`)))).data.devices[0].trusted).toBe(true)
    expect((await readJson(await app.request(...post(`/api/cloud-sync/devices/${fingerprint}/revoke`)))).data.devices[0].trusted).toBe(false)
    expect((await app.request(...post(`/api/cloud-sync/devices/${'0'.repeat(64)}/trust`))).status).toBe(404)
    const withToken = createTestApp({ apiToken: 'token' })
    const res = await withToken.app.request(`/api/cloud-sync/devices/${fingerprint}/trust`, { method: 'POST', headers: { authorization: 'Bearer token' } })
    expect(res.status).toBe(403)
  })

  test('クラウドの変更を取り込むと、開いている画面に知らせる', async () => {
    const { app, cloud } = setup()
    await app.request(...post('/api/cloud-sync/connect', { code: connectionCode() }))
    const reader = (await app.request('/api/events')).body!.getReader()
    await reader.read() // 接続直後の1回
    cloud.put({ syncId: 'l1', kind: 'label', deleted: false, editedAt: Date.now(), data: { name: 'L', color: '#112233', createdAt: '2026-12-01 00:00:00' } })
    await app.request(...post('/api/cloud-sync/run'))
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('event: change')
    await reader.cancel()
  })
})
