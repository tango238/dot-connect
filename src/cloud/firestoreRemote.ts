import type { CloudConnection } from './connection'

// Firestore / Firebase Auth の REST 呼び出し。SDK を使わないのは、サーバーが
// `bun build --compile` の単体バイナリになることと、必要なのが「変更分を読む」
// 「まとめて書く」「トークンを更新する」の3つだけなため。
//
// 管理者権限(サービスアカウント)は使わず本人の ID トークンで読み書きするので、
// firestore.rules がそのまま効く。

/** users/{uid}/records/{syncId} の1件。 */
export interface RemoteRecord {
  readonly syncId: string
  readonly kind: string
  readonly deleted: boolean
  /** 編集した時刻(端末の時計、epoch ms)。大きい方が勝つ。 */
  readonly editedAt: number
  readonly data: Readonly<Record<string, unknown>>
}

export interface PullResult {
  readonly records: readonly RemoteRecord[]
  /** 次回の pull に渡す。 */
  readonly cursor: string
}

export interface CloudRemote {
  /** cursor(null は最初から)以降に書かれた分。少し重ねて読むので重複しうる。 */
  pull(cursor: string | null): Promise<PullResult>
  /** 書けた件の syncId。ルールに拒否された件(相手の方が新しい等)は含まない。 */
  push(records: readonly RemoteRecord[]): Promise<ReadonlySet<string>>
}

/** ログインし直さない限り直らない失敗。 */
export class CloudAuthError extends Error {
  override name = 'CloudAuthError'
}

/** ルールによる拒否。 */
export class CloudDeniedError extends Error {
  override name = 'CloudDeniedError'
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>

export interface CloudEndpoints {
  readonly firestore: string
  readonly auth: string
}

const PAGE_SIZE = 300
const PUSH_BATCH_SIZE = 100
const REQUEST_TIMEOUT_MS = 20_000
// syncedAt はサーバーがリクエストを受けた時刻なので、読み取り時刻より前の
// syncedAt を持つ書き込みが後から見えることがある。その分を重ねて読む。
const OVERLAP_MS = 10_000

/** エミュレータの環境変数(firebase emulators:exec が設定する)があればそちら。 */
export function resolveEndpoints(env: Record<string, string | undefined>): CloudEndpoints {
  const firestore = env.FIRESTORE_EMULATOR_HOST
  const auth = env.FIREBASE_AUTH_EMULATOR_HOST
  return {
    firestore: firestore ? `http://${firestore}` : 'https://firestore.googleapis.com',
    auth: auth ? `http://${auth}/securetoken.googleapis.com` : 'https://securetoken.googleapis.com',
  }
}

interface FirestoreValue {
  nullValue?: null
  stringValue?: string
  integerValue?: string
  doubleValue?: number
  booleanValue?: boolean
  timestampValue?: string
  mapValue?: { fields?: Record<string, FirestoreValue> }
}

function encodeValue(value: unknown): FirestoreValue {
  if (value === null) return { nullValue: null }
  if (typeof value === 'string') return { stringValue: value }
  if (typeof value === 'boolean') return { booleanValue: value }
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? { integerValue: String(value) } : { doubleValue: value }
  }
  if (typeof value === 'object') {
    return { mapValue: { fields: encodeFields(value as Record<string, unknown>) } }
  }
  throw new Error(`Unsupported Firestore value: ${typeof value}`)
}

function encodeFields(data: Readonly<Record<string, unknown>>): Record<string, FirestoreValue> {
  return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, encodeValue(value)]))
}

function decodeValue(value: FirestoreValue): unknown {
  if (value.stringValue !== undefined) return value.stringValue
  if (value.integerValue !== undefined) return Number(value.integerValue)
  if (value.doubleValue !== undefined) return value.doubleValue
  if (value.booleanValue !== undefined) return value.booleanValue
  if (value.timestampValue !== undefined) return value.timestampValue
  if (value.mapValue !== undefined) return decodeFields(value.mapValue.fields ?? {})
  return null
}

function decodeFields(fields: Record<string, FirestoreValue>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decodeValue(value)]))
}

interface FirestoreDocument {
  name: string
  fields?: Record<string, FirestoreValue>
}

function decodeRecord(doc: FirestoreDocument): RemoteRecord {
  const { kind, deleted, editedAt, data } = decodeFields(doc.fields ?? {})
  return {
    syncId: doc.name.slice(doc.name.lastIndexOf('/') + 1),
    kind: typeof kind === 'string' ? kind : '',
    deleted: deleted === true,
    editedAt: typeof editedAt === 'number' ? editedAt : 0,
    data: typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {},
  }
}

interface ErrorBody {
  error?: { message?: string; status?: string }
}

// runQuery はエラーを配列で包んで返すことがある。
async function readError(res: Response): Promise<{ message: string; status: string }> {
  const json = (await res.json().catch(() => ({}))) as ErrorBody | ErrorBody[]
  const error = (Array.isArray(json) ? json[0] : json)?.error
  return { message: error?.message ?? `HTTP ${res.status}`, status: error?.status ?? '' }
}

export interface FirestoreRemoteOptions {
  readonly fetch?: FetchFn
  readonly endpoints?: CloudEndpoints
  readonly now?: () => number
  /** Google がトークンを差し替えたとき、保存し直すために呼ぶ。 */
  readonly onRefreshToken?: (refreshToken: string) => void
}

export function createFirestoreRemote(connection: CloudConnection, options: FirestoreRemoteOptions = {}): CloudRemote {
  const fetchFn: FetchFn = options.fetch ?? ((url, init) => fetch(url, init))
  const endpoints = options.endpoints ?? resolveEndpoints(process.env)
  const now = options.now ?? Date.now
  const documents = `projects/${connection.projectId}/databases/(default)/documents`
  const userPath = `${documents}/users/${connection.uid}`

  let refreshToken = connection.refreshToken
  let idToken: { value: string; expiresAt: number } | null = null

  async function send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetchFn(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    } catch {
      // 元のメッセージには URL(API キー入り)が混ざりうる。
      throw new Error('Firebase に接続できません')
    }
  }

  async function getIdToken(): Promise<string> {
    if (idToken !== null && now() < idToken.expiresAt) return idToken.value
    const res = await send(`${endpoints.auth}/v1/token?key=${connection.apiKey}`, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
    })
    if (!res.ok) {
      const { message } = await readError(res)
      if (res.status >= 500 || res.status === 429) throw new Error(`Firebase の認証サーバーが応答しません (HTTP ${res.status})`)
      throw new CloudAuthError(`Firebase の認証に失敗しました (${message})。接続コードを発行し直してください`)
    }
    const json = (await res.json()) as { id_token: string; refresh_token?: string; expires_in: string; user_id?: string }
    if (json.user_id !== undefined && json.user_id !== connection.uid) {
      throw new CloudAuthError('接続コードのアカウントが一致しません。接続コードを発行し直してください')
    }
    if (json.refresh_token && json.refresh_token !== refreshToken) {
      refreshToken = json.refresh_token
      options.onRefreshToken?.(refreshToken)
    }
    // 期限ぎりぎりのトークンを使わないよう、1分早く切らす。
    idToken = { value: json.id_token, expiresAt: now() + (Number(json.expires_in) - 60) * 1000 }
    return idToken.value
  }

  async function post(path: string, body: unknown): Promise<unknown> {
    const res = await send(`${endpoints.firestore}/v1/${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await getIdToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (res.ok) return res.json()
    const { message, status } = await readError(res)
    if (res.status === 401) {
      idToken = null
      throw new Error('Firebase の認証が切れました。次の同期でつなぎ直します')
    }
    if (res.status === 403 && status === 'PERMISSION_DENIED') {
      throw new CloudDeniedError(
        'Firestore に拒否されました。allowedUsers への登録と、ルールのデプロイを確認してください'
      )
    }
    if (res.status === 429) throw new Error('Firestore の利用上限に達しました。時間をおいて再試行します')
    throw new Error(`Firestore の呼び出しに失敗しました: ${message}`)
  }

  async function pull(cursor: string | null): Promise<PullResult> {
    const records: RemoteRecord[] = []
    let readTime: string | null = null
    let last: FirestoreDocument | null = null
    for (;;) {
      const structuredQuery: Record<string, unknown> = {
        from: [{ collectionId: 'records' }],
        orderBy: [{ field: { fieldPath: 'syncedAt' } }, { field: { fieldPath: '__name__' } }],
        limit: PAGE_SIZE,
      }
      if (cursor !== null) {
        structuredQuery.where = {
          fieldFilter: {
            field: { fieldPath: 'syncedAt' },
            op: 'GREATER_THAN_OR_EQUAL',
            value: { timestampValue: new Date(Date.parse(cursor) - OVERLAP_MS).toISOString() },
          },
        }
      }
      if (last !== null) {
        structuredQuery.startAt = { values: [last.fields?.syncedAt, { referenceValue: last.name }], before: false }
      }
      const rows = (await post(`${userPath}:runQuery`, { structuredQuery })) as {
        document?: FirestoreDocument
        readTime?: string
      }[]
      // 最初のページの時刻を使う: 後のページを読む間の書き込みを取りこぼさない。
      readTime ??= rows.find((row) => row.readTime !== undefined)?.readTime ?? null
      const docs = rows.flatMap((row) => (row.document ? [row.document] : []))
      records.push(...docs.map(decodeRecord))
      last = docs.at(-1) ?? null
      if (docs.length < PAGE_SIZE) break
    }
    return { records, cursor: readTime ?? cursor ?? new Date(0).toISOString() }
  }

  function toWrite(record: RemoteRecord): unknown {
    return {
      update: {
        name: `${userPath}/records/${record.syncId}`,
        fields: encodeFields({
          kind: record.kind,
          deleted: record.deleted,
          editedAt: record.editedAt,
          data: record.data,
        }),
      },
      updateTransforms: [{ fieldPath: 'syncedAt', setToServerValue: 'REQUEST_TIME' }],
    }
  }

  async function push(records: readonly RemoteRecord[]): Promise<ReadonlySet<string>> {
    const accepted = new Set<string>()
    async function commit(batch: readonly RemoteRecord[]): Promise<void> {
      try {
        await post(`${documents}:commit`, { writes: batch.map(toWrite) })
        for (const record of batch) accepted.add(record.syncId)
      } catch (err) {
        if (!(err instanceof CloudDeniedError)) throw err
        // commit は全件まとめて成否が決まる。1件でも拒否されたら分けて送り直す。
        if (batch.length > 1) for (const record of batch) await commit([record])
      }
    }
    for (let i = 0; i < records.length; i += PUSH_BATCH_SIZE) await commit(records.slice(i, i + PUSH_BATCH_SIZE))
    return accepted
  }

  return { pull, push }
}
