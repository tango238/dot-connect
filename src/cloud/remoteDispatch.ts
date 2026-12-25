import type { Database } from 'bun:sqlite'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { z } from 'zod'
import { logger } from '../logger'
import { NotFoundError } from '../services/errors'
import type { RemoteRecord } from './firestoreRemote'
import { createIdMap } from './ledger'

// スマホから Rex への投入依頼。Mac での確認を挟まずに投入するので、Firestore に
// 書けること(= Google アカウントや接続コードを持っていること)だけでは通さない。
//
// - 端末は自分の中で鍵を作り、公開鍵を `device` レコードとして載せる
// - どの端末を信頼するかは、この Mac の DB(cloud_devices)だけが持つ。画面で
//   確認コードを見比べて承認する。Firestore 側の値は判断に使わない
// - 依頼(`dispatch` レコード)には端末の署名が付く。信頼した鍵で検証できた
//   ものだけを投入する。同じ依頼は一度しか扱わず、古い依頼は捨てる

export const REQUEST_TTL_MS = 10 * 60_000
// 端末の時計が進んでいる分の許容。firestore.rules の editedAt と同じ幅。
const CLOCK_SKEW_MS = 5 * 60_000
const MESSAGE_MAX_LENGTH = 300

export const REMOTE_KINDS: readonly string[] = ['device', 'dispatch']

const deviceData = z.object({
  name: z.string().trim().min(1).max(100),
  publicKey: z.string().regex(/^[A-Za-z0-9+/]+=*$/).max(400),
  createdAt: z.string().max(40),
})

// 署名する文字列に改行が混ざらないよう、ID の文字を絞る。
const requestData = z.object({
  todoId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
  deviceId: z.string().regex(/^[0-9a-f]{64}$/),
  requestedAt: z.number().int().nonnegative(),
  signature: z.string().regex(/^[A-Za-z0-9+/]+=*$/).max(400),
})
const REQUEST_ID = /^dispatch-[A-Za-z0-9_-]{8,64}$/

export type DispatchState = 'running' | 'done' | 'failed'

interface DeviceRow {
  fingerprint: string
  name: string
  public_key: string
  created_at: string
  trusted_at: string | null
  edited_at: number
  dirty: number
}

interface DispatchRow {
  request_id: string
  data: string
  state: DispatchState
  message: string | null
  handled_at: number
  edited_at: number
  dirty: number
}

export interface Device {
  readonly fingerprint: string
  /** スマホの画面と見比べる確認コード。 */
  readonly code: string
  readonly name: string
  readonly trusted: boolean
}

export interface DispatchJob {
  readonly requestId: string
  readonly todoId: number
}

export function fingerprintOf(publicKey: string): string {
  return createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('hex')
}

/** 先頭 64 bit。Android 側 model/Dispatch.kt の deviceCode と同じ形。 */
export function deviceCode(fingerprint: string): string {
  return fingerprint.slice(0, 16).toUpperCase().match(/.{4}/g)!.join('-')
}

/** 署名の対象。Android 側 dispatchMessage と同じ。 */
export function dispatchMessage(request: { deviceId: string; requestId: string; todoId: string; requestedAt: number }): string {
  return ['dot-connect-dispatch-v1', request.deviceId, request.requestId, request.todoId, request.requestedAt].join('\n')
}

function isP256Key(publicKey: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' })
    return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1'
  } catch {
    return false
  }
}

function isSigned(publicKey: string, message: string, signature: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' })
    return verify('sha256', Buffer.from(message), { key, dsaEncoding: 'der' }, Buffer.from(signature, 'base64'))
  } catch {
    return false
  }
}

function deviceRow(db: Database, fingerprint: string): DeviceRow | null {
  return db.query('SELECT * FROM cloud_devices WHERE fingerprint = ?').get(fingerprint) as DeviceRow | null
}

// クラウド側の表示(承認済みか・結果)がこの Mac の持つ事実と食い違っていたら、
// 相手より新しい時刻で送り直す。
function reassert(db: Database, table: 'cloud_devices' | 'cloud_dispatches', key: string, remoteEditedAt: number, now: number): void {
  const column = table === 'cloud_devices' ? 'fingerprint' : 'request_id'
  db.run(`UPDATE ${table} SET edited_at = ?, dirty = 1 WHERE ${column} = ?`, [Math.max(now, remoteEditedAt + 1), key])
}

function receiveDevice(db: Database, record: RemoteRecord, now: number): void {
  const parsed = deviceData.safeParse(record.data)
  const fingerprint = record.syncId.slice('device-'.length)
  // 文書 ID が鍵そのものから決まるので、登録後に鍵だけ差し替えることはできない。
  if (!parsed.success || fingerprintOf(parsed.data.publicKey) !== fingerprint || !isP256Key(parsed.data.publicKey)) {
    logger.warn('形の正しくない端末の登録を飛ばしました', { syncId: record.syncId })
    return
  }
  const row = deviceRow(db, fingerprint)
  if (record.deleted) {
    if (row !== null && row.trusted_at === null) db.run('DELETE FROM cloud_devices WHERE fingerprint = ?', [fingerprint])
    return
  }
  if (row === null) {
    db.run('INSERT INTO cloud_devices (fingerprint, name, public_key, created_at, edited_at) VALUES (?, ?, ?, ?, ?)', [
      fingerprint, parsed.data.name, parsed.data.publicKey, parsed.data.createdAt, record.editedAt,
    ])
  } else if (record.editedAt < row.edited_at) {
    return
  } else if (row.trusted_at === null) {
    // 承認した後は、承認したときに見ていた名前を変えさせない。
    db.run('UPDATE cloud_devices SET name = ?, edited_at = ? WHERE fingerprint = ?', [parsed.data.name, record.editedAt, fingerprint])
  }
  const trusted = row !== null && row.trusted_at !== null
  if ((record.data.trusted === true) !== trusted) reassert(db, 'cloud_devices', fingerprint, record.editedAt, now)
}

function refusal(db: Database, requestId: string, data: Readonly<Record<string, unknown>>, now: number): string | number {
  if (!REQUEST_ID.test(requestId)) return '依頼の形が正しくありません'
  const parsed = requestData.safeParse(data)
  if (!parsed.success) return '依頼の形が正しくありません'
  const request = parsed.data
  const device = deviceRow(db, request.deviceId)
  if (device === null || device.trusted_at === null) {
    return 'この端末はまだ信頼されていません。Mac の設定の「スマホ同期」で承認してください'
  }
  if (!isSigned(device.public_key, dispatchMessage({ ...request, requestId }), request.signature)) {
    return '署名を確認できませんでした'
  }
  if (request.requestedAt < now - REQUEST_TTL_MS || request.requestedAt > now + CLOCK_SKEW_MS) {
    return '依頼から時間が経ちすぎたため、投入しませんでした。もう一度依頼してください'
  }
  const todoId = createIdMap(db).toLocal('todo', request.todoId)
  const todo =
    todoId === null
      ? null
      : (db.query('SELECT status, dispatch_mode FROM todos WHERE id = ?').get(todoId) as { status: string; dispatch_mode: string | null } | null)
  if (todoId === null || todo === null) return 'この TODO は Mac にありません'
  if (todo.status === 'done') return '完了した TODO は投入できません'
  if (todo.dispatch_mode === 'self') return 'この TODO は Mac で「自分でやる」に設定されています'
  return todoId
}

function receiveDispatch(db: Database, record: RemoteRecord, now: number): DispatchJob | null {
  if (record.deleted) return null
  const row = db.query('SELECT * FROM cloud_dispatches WHERE request_id = ?').get(record.syncId) as DispatchRow | null
  if (row !== null) {
    // 一度扱った依頼は、書き換えられても二度と投入しない。
    if (row.state !== 'running' && record.data.state !== row.state && record.editedAt >= row.edited_at) {
      reassert(db, 'cloud_dispatches', record.syncId, record.editedAt, now)
    }
    return null
  }
  if (record.data.state !== 'requested') return null
  const result = refusal(db, record.syncId, record.data, now)
  const refused = typeof result === 'string'
  if (refused) logger.warn('スマホからの投入依頼を断りました', { requestId: record.syncId, reason: result })
  db.run(
    'INSERT INTO cloud_dispatches (request_id, data, state, message, handled_at, edited_at, dirty) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [record.syncId, JSON.stringify(record.data), refused ? 'failed' : 'running', refused ? result : null, now, Math.max(now, record.editedAt + 1), refused ? 1 : 0]
  )
  return refused ? null : { requestId: record.syncId, todoId: result }
}

/** 受け取った端末の登録と投入依頼を記録し、投入してよい依頼を返す。 */
export function receiveRemote(db: Database, records: readonly RemoteRecord[], now: number): DispatchJob[] {
  const jobs: DispatchJob[] = []
  db.transaction(() => {
    // 端末が先。同じ回に届いた登録と依頼を正しい順で見る。
    for (const record of records) if (record.kind === 'device' && record.syncId.startsWith('device-')) receiveDevice(db, record, now)
    for (const record of records) {
      if (record.kind !== 'dispatch') continue
      const job = receiveDispatch(db, record, now)
      if (job !== null) jobs.push(job)
    }
  })()
  return jobs
}

export function finishDispatch(db: Database, requestId: string, state: 'done' | 'failed', message: string | null, now: number): void {
  db.run(
    'UPDATE cloud_dispatches SET state = ?, message = ?, handled_at = ?, edited_at = MAX(?, edited_at + 1), dirty = 1 WHERE request_id = ?',
    [state, message?.slice(0, MESSAGE_MAX_LENGTH) ?? null, now, now, requestId]
  )
}

/** 投入の途中でサーバーが止まった依頼。結果が分からないので、やり直さない。 */
export function failInterrupted(db: Database, now: number): void {
  const rows = db.query("SELECT request_id FROM cloud_dispatches WHERE state = 'running'").all() as { request_id: string }[]
  for (const row of rows) {
    finishDispatch(db, row.request_id, 'failed', 'Mac のアプリが途中で止まったため、結果を確認できませんでした。Mac で確認してください', now)
  }
}

export function listDevices(db: Database): Device[] {
  const rows = db.query('SELECT * FROM cloud_devices ORDER BY trusted_at IS NULL, created_at, fingerprint').all() as DeviceRow[]
  return rows.map((row) => ({
    fingerprint: row.fingerprint,
    code: deviceCode(row.fingerprint),
    name: row.name,
    trusted: row.trusted_at !== null,
  }))
}

/** @throws NotFoundError */
export function setDeviceTrusted(db: Database, fingerprint: string, trusted: boolean, now: number): void {
  const changed = db.run(
    'UPDATE cloud_devices SET trusted_at = ?, edited_at = MAX(?, edited_at + 1), dirty = 1 WHERE fingerprint = ?',
    [trusted ? new Date(now).toISOString() : null, now, fingerprint]
  )
  if (changed.changes === 0) throw new NotFoundError('端末が見つかりません')
}

export function countRemotePending(db: Database): number {
  const row = db
    .query("SELECT (SELECT COUNT(*) FROM cloud_devices WHERE dirty = 1) + (SELECT COUNT(*) FROM cloud_dispatches WHERE dirty = 1 AND state != 'running') AS n")
    .get() as { n: number }
  return row.n
}

export function listRemotePending(db: Database): RemoteRecord[] {
  const devices = db.query('SELECT * FROM cloud_devices WHERE dirty = 1').all() as DeviceRow[]
  const dispatches = db.query("SELECT * FROM cloud_dispatches WHERE dirty = 1 AND state != 'running'").all() as DispatchRow[]
  return [
    ...devices.map((row) => ({
      syncId: `device-${row.fingerprint}`,
      kind: 'device',
      deleted: false,
      editedAt: row.edited_at,
      // trusted は表示用。投入の可否は、この Mac の cloud_devices で決まる。
      data: { name: row.name, publicKey: row.public_key, createdAt: row.created_at, trusted: row.trusted_at !== null },
    })),
    ...dispatches.map((row) => ({
      syncId: row.request_id,
      kind: 'dispatch',
      deleted: false,
      editedAt: row.edited_at,
      data: { ...(JSON.parse(row.data) as Record<string, unknown>), state: row.state, message: row.message, handledAt: row.handled_at },
    })),
  ]
}

export function markRemotePushed(db: Database, records: readonly RemoteRecord[], accepted: ReadonlySet<string>): void {
  for (const record of records) {
    if (!accepted.has(record.syncId)) continue
    if (record.kind === 'device') {
      db.run('UPDATE cloud_devices SET dirty = 0 WHERE fingerprint = ? AND edited_at = ?', [record.syncId.slice('device-'.length), record.editedAt])
    } else if (record.kind === 'dispatch') {
      db.run('UPDATE cloud_dispatches SET dirty = 0 WHERE request_id = ? AND edited_at = ?', [record.syncId, record.editedAt])
    }
  }
}
