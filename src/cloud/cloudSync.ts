import type { Database } from 'bun:sqlite'
import { logger } from '../logger'
import { BadRequestError, ConflictError, NotFoundError } from '../services/errors'
import {
  loadConnection,
  loadCursor,
  parseConnectionCode,
  removeConnection,
  saveConnection,
  saveCursor,
  type CloudConnection,
} from './connection'
import { CloudAuthError, createFirestoreRemote, type CloudRemote } from './firestoreRemote'
import { applyRemote, countPending, listPending, markPushed, scanLocalChanges } from './ledger'
import {
  countRemotePending,
  failInterrupted,
  finishDispatch,
  listDevices,
  listRemotePending,
  markRemotePushed,
  receiveRemote,
  setDeviceTrusted,
  type Device,
  type DispatchJob,
} from './remoteDispatch'

// SQLite と Firestore の双方向同期。接続コードを登録するまで何もしない。
//
// 1回の同期 = 手元の変更を拾う → クラウドの変更分を読む → 反映 → 未送信を送る。
// 手元で何か書かれたら約1秒後に、そうでなければ一定間隔で走る。オフラインの
// 間も「拾う」だけは続くので、編集時刻は実際の編集とほぼ同じになる。

// 1回あたり最低でも 2 読み取り(クエリと allowedUsers の確認)。15 秒なら
// 1 日約 1.2 万で、無料枠(5 万)に収まる。
export const SYNC_INTERVAL_MS = 15_000
const MAX_BACKOFF_MS = 5 * 60_000
const LOCAL_CHANGE_DELAY_MS = 1_000

export interface CloudSyncStatus {
  readonly connected: boolean
  readonly projectId: string | null
  readonly email: string | null
  readonly syncing: boolean
  readonly lastSyncedAt: string | null
  readonly error: string | null
  readonly pending: number
  /** Rex への投入を依頼できるよう登録された端末(未承認を含む)。 */
  readonly devices: readonly Device[]
}

/** TODO を Rex に投入する。結果に添える注意があれば返す。 */
export type DispatchHandler = (todoId: number) => Promise<string | null>

export interface CloudSync {
  status(): CloudSyncStatus
  /** 接続コードを確かめてから保存し、最初の同期まで行う。 */
  connect(code: string): Promise<CloudSyncStatus>
  disconnect(): Promise<CloudSyncStatus>
  /** いま同期する。失敗は status().error に入る。 */
  syncNow(): Promise<CloudSyncStatus>
  /** 手元に書き込みがあったことを知らせる(少し待ってまとめて送る)。 */
  notifyLocalChange(): void
  /** @throws NotFoundError */
  setDeviceTrusted(fingerprint: string, trusted: boolean): CloudSyncStatus
  /** 信頼した端末からの投入依頼を実行する処理。未設定なら依頼は失敗になる。 */
  onDispatchRequest(handler: DispatchHandler): void
  /** クラウドの変更を手元に反映したときに呼ばれる。 */
  onApplied(listener: () => void): void
  start(): void
  stop(): void
}

export interface CloudSyncOptions {
  readonly createRemote?: (connection: CloudConnection, onRefreshToken: (token: string) => void) => CloudRemote
  readonly now?: () => number
  readonly localChangeDelayMs?: number
  readonly intervalMs?: number
}

export function createCloudSync(db: Database, options: CloudSyncOptions = {}): CloudSync {
  const now = options.now ?? Date.now
  const intervalMs = options.intervalMs ?? SYNC_INTERVAL_MS
  const createRemote =
    options.createRemote ?? ((connection, onRefreshToken) => createFirestoreRemote(connection, { onRefreshToken }))

  let session: { connection: CloudConnection; remote: CloudRemote } | null = null
  let running = false
  let inFlight: Promise<void> | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let failures = 0
  let needsReconnect = false
  let lastSyncedAt: string | null = null
  let error: string | null = null
  const listeners = new Set<() => void>()
  let dispatchHandler: DispatchHandler | null = null
  failInterrupted(db, now())

  function openSession(connection: CloudConnection): { connection: CloudConnection; remote: CloudRemote } {
    const remote = createRemote(connection, (refreshToken) => {
      // 接続を確かめている途中(未保存)や、外した後には保存しない。
      if (session?.remote === remote) saveConnection(db, { ...connection, refreshToken })
      else pendingToken.set(remote, refreshToken)
    })
    return { connection, remote }
  }
  // 接続の確認中に差し替えられたトークン。保存するときに使う。
  const pendingToken = new WeakMap<CloudRemote, string>()

  const saved = loadConnection(db)
  if (saved !== null) session = openSession(saved)

  function status(): CloudSyncStatus {
    return {
      connected: session !== null,
      projectId: session?.connection.projectId ?? null,
      email: session?.connection.email || null,
      syncing: inFlight !== null,
      lastSyncedAt,
      error,
      pending: session === null ? 0 : countPending(db) + countRemotePending(db),
      devices: session === null ? [] : listDevices(db),
    }
  }

  async function runCycle(): Promise<void> {
    const current = session
    if (current === null) return
    try {
      scanLocalChanges(db, now())
      if (needsReconnect) return
      const pulled = await current.remote.pull(loadCursor(db))
      if (session !== current) return
      // 読んでいる間の手元の編集にも時刻を付けてから、新しさを比べる。
      scanLocalChanges(db, now())
      const applied = applyRemote(db, pulled.records)
      // 依頼された TODO 自体が同じ回に届くことがあるので、取り込んだ後に見る。
      const jobs = receiveRemote(db, pulled.records, now())
      saveCursor(db, pulled.cursor)
      for (const job of jobs) void runDispatch(job)
      if (applied > 0) for (const listener of listeners) listener()

      const pending = [...listPending(db), ...listRemotePending(db)]
      if (pending.length > 0) {
        const accepted = await current.remote.push(pending)
        if (session !== current) return
        markPushed(db, pending, accepted)
        markRemotePushed(db, pending, accepted)
        const rejected = pending.length - accepted.size
        if (rejected > 0) {
          // 読んだ直後に相手が更新したなら、次の回で取り込まれて解消する。
          throw new Error(`${rejected}件を送れませんでした。次の同期でやり直します(続く場合は Mac の時計を確認してください)`)
        }
      }
      failures = 0
      error = null
      lastSyncedAt = new Date(now()).toISOString()
    } catch (err) {
      if (session !== current) return
      failures++
      const message = err instanceof Error ? err.message : String(err)
      if (message !== error) logger.warn('Firestore との同期に失敗しました', { message })
      error = message
      if (err instanceof CloudAuthError) needsReconnect = true
    }
  }

  // 同期の周期とは別に走らせる(エージェントの起動待ちで数十秒かかる)。
  async function runDispatch(job: DispatchJob): Promise<void> {
    let state: 'done' | 'failed' = 'done'
    let message: string | null
    try {
      if (dispatchHandler === null) throw new BadRequestError('この Mac では投入を受け付けていません')
      message = await dispatchHandler(job.todoId)
      logger.info('スマホからの依頼で Rex に投入しました', { todoId: job.todoId })
    } catch (err) {
      state = 'failed'
      // 利用者向けに書かれた失敗だけをそのまま返す。それ以外はログに残す。
      const known = err instanceof BadRequestError || err instanceof ConflictError || err instanceof NotFoundError
      message = known ? err.message : '投入に失敗しました。Mac のログを確認してください'
      logger.warn('スマホからの依頼の投入に失敗しました', { todoId: job.todoId, message: err instanceof Error ? err.message : String(err) })
    }
    finishDispatch(db, job.requestId, state, message, now())
    for (const listener of listeners) listener()
    notifyLocalChange()
  }

  function notifyLocalChange(): void {
    // 同期中なら、終わった後の予約を早める。
    if (inFlight !== null) void inFlight.then(() => schedule(options.localChangeDelayMs ?? LOCAL_CHANGE_DELAY_MS))
    else schedule(options.localChangeDelayMs ?? LOCAL_CHANGE_DELAY_MS)
  }

  function sync(): Promise<void> {
    inFlight ??= runCycle().finally(() => {
      inFlight = null
      scheduleNext()
    })
    return inFlight
  }

  function schedule(ms: number): void {
    if (!running || session === null) return
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      void sync()
    }, ms)
  }

  function scheduleNext(): void {
    schedule(Math.min(intervalMs * 2 ** Math.min(failures, 10), Math.max(MAX_BACKOFF_MS, intervalMs)))
  }

  async function connect(code: string): Promise<CloudSyncStatus> {
    const candidate = openSession(parseConnectionCode(code))
    try {
      // 保存する前に、認証とルールの両方が通ることを確かめる。
      await candidate.remote.pull(new Date(now()).toISOString())
    } catch (err) {
      throw new ConflictError(err instanceof Error ? err.message : String(err))
    }
    await inFlight
    const connection = {
      ...candidate.connection,
      refreshToken: pendingToken.get(candidate.remote) ?? candidate.connection.refreshToken,
    }
    saveConnection(db, connection)
    session = { connection, remote: candidate.remote }
    failures = 0
    needsReconnect = false
    error = null
    lastSyncedAt = null
    logger.info('Firestore 同期を接続しました', { projectId: connection.projectId })
    await sync()
    return status()
  }

  async function disconnect(): Promise<CloudSyncStatus> {
    session = null
    if (timer !== null) clearTimeout(timer)
    timer = null
    removeConnection(db)
    await inFlight
    error = null
    lastSyncedAt = null
    return status()
  }

  return {
    status,
    connect,
    disconnect,
    async syncNow() {
      await sync()
      return status()
    },
    notifyLocalChange,
    setDeviceTrusted(fingerprint, trusted) {
      setDeviceTrusted(db, fingerprint, trusted, now())
      logger.info(trusted ? '端末を信頼しました' : '端末の信頼を取り消しました', { fingerprint })
      notifyLocalChange()
      return status()
    },
    onDispatchRequest(handler) {
      dispatchHandler = handler
    },
    onApplied(listener) {
      listeners.add(listener)
    },
    start() {
      if (running) return
      running = true
      if (session !== null) void sync()
    },
    stop() {
      running = false
      if (timer !== null) clearTimeout(timer)
      timer = null
    },
  }
}
