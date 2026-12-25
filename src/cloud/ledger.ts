import type { Database } from 'bun:sqlite'
import { ZodError } from 'zod'
import { logger } from '../logger'
import type { RemoteRecord } from './firestoreRemote'
import { REMOTE_KINDS } from './remoteDispatch'
import {
  KINDS,
  MissingParentError,
  deleteRecord,
  hashData,
  isKind,
  newSyncId,
  readRecords,
  writeRecord,
  type IdMap,
  type Kind,
} from './records'

// 台帳(sync_records)と手元の表の突き合わせ。ネットワークには触らない。
//
// 変更の検出は、書き込み経路ごとに印を付けるのではなく全行の指紋を比べる。
// TODO を書き換える場所は多く(画面・MCP・Grill・PR の取得・カスケード削除)、
// 付け忘れが「同期されない」という見えない不具合になるため。

interface LedgerRow {
  sync_id: string
  kind: Kind
  local_id: number
  hash: string
  edited_at: number
  dirty: number
  deleted: number
}

function rowBySyncId(db: Database, syncId: string): LedgerRow | null {
  return db.query('SELECT * FROM sync_records WHERE sync_id = ?').get(syncId) as LedgerRow | null
}

export function createIdMap(db: Database): IdMap {
  const toSync = db.query('SELECT sync_id FROM sync_records WHERE kind = ? AND local_id = ?')
  const toLocal = db.query('SELECT local_id FROM sync_records WHERE kind = ? AND sync_id = ? AND deleted = 0')
  return {
    toSync(kind, localId) {
      if (localId === null) return null
      return (toSync.get(kind, localId) as { sync_id: string } | null)?.sync_id ?? null
    },
    toLocal(kind, syncId) {
      if (syncId === null) return null
      return (toLocal.get(kind, syncId) as { local_id: number } | null)?.local_id ?? null
    },
  }
}

function upsert(db: Database, row: Omit<LedgerRow, 'dirty' | 'deleted'> & { dirty: boolean; deleted: boolean }): void {
  db.run(
    `INSERT INTO sync_records (sync_id, kind, local_id, hash, edited_at, dirty, deleted) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(sync_id) DO UPDATE SET local_id = excluded.local_id, hash = excluded.hash,
       edited_at = excluded.edited_at, dirty = excluded.dirty, deleted = excluded.deleted`,
    [row.sync_id, row.kind, row.local_id, row.hash, row.edited_at, row.dirty ? 1 : 0, row.deleted ? 1 : 0]
  )
}

/** 前回から変わった行に、未送信の印と編集時刻を付ける。 */
export function scanLocalChanges(db: Database, now: number): void {
  const ids = createIdMap(db)
  db.transaction(() => {
    for (const kind of KINDS) {
      const known = new Map(
        (db.query('SELECT * FROM sync_records WHERE kind = ? AND deleted = 0').all(kind) as LedgerRow[]).map((row) => [
          row.local_id,
          row,
        ])
      )
      for (const record of readRecords(db, kind, ids)) {
        const hash = hashData(record.data)
        const row = known.get(record.localId)
        known.delete(record.localId)
        if (row?.hash === hash) continue
        if (row) {
          upsert(db, { ...row, hash, edited_at: Math.max(now, row.edited_at + 1), dirty: true, deleted: false })
          continue
        }
        const syncId = newSyncId(kind, record)
        const previous = rowBySyncId(db, syncId)
        upsert(db, {
          sync_id: syncId,
          kind,
          local_id: record.localId,
          hash,
          // 初めて見る行は「今」ではなく行自身の時刻にする。古いバックアップに
          // 戻したとき、古い内容がクラウドの新しい内容に勝たないように。
          // 一度消したものの作り直し(previous)は、消した時刻より後にする。
          edited_at: previous
            ? Math.max(now, previous.edited_at + 1)
            : Math.min(now, Date.parse(`${record.changedAt.replace(' ', 'T')}Z`) || now),
          dirty: true,
          deleted: false,
        })
      }
      for (const row of known.values()) {
        upsert(db, { ...row, hash: '', edited_at: Math.max(now, row.edited_at + 1), dirty: true, deleted: true })
      }
    }
  })()
}

function applyOne(db: Database, ids: IdMap, kind: Kind, record: RemoteRecord): boolean {
  const row = rowBySyncId(db, record.syncId)
  if (row !== null && row.edited_at > record.editedAt) return false
  // 同時刻の編集は、どの端末でも同じ結果になるよう「クラウドにある方」で決める。
  // 未送信なら、この後こちらが送ってクラウドを上書きする(ルールは同時刻を通す)
  // ので手元を残す。送信済みなのにクラウドの内容が違うなら、相手が後から同時刻で
  // 書いたということなので、クラウド側を採用する。
  if (row !== null && row.edited_at === record.editedAt && row.dirty === 1) return false
  if (record.deleted) {
    if (row === null) return false
    if (row.deleted === 0) deleteRecord(db, kind, row.local_id)
    upsert(db, { ...row, hash: '', edited_at: record.editedAt, dirty: false, deleted: true })
    return row.deleted === 0
  }
  const base = { sync_id: record.syncId, kind, edited_at: record.editedAt, dirty: false, deleted: false }
  if (row !== null && row.deleted === 0 && row.hash === hashData(record.data)) {
    upsert(db, { ...base, local_id: row.local_id, hash: row.hash })
    return false
  }
  if (row !== null && row.dirty === 1) {
    logger.info('手元の編集より新しい変更がクラウドにあるため、クラウド側を採用します', { kind, localId: row.local_id })
  }
  const localId = writeRecord(db, kind, row === null || row.deleted === 1 ? null : row.local_id, record.data, ids, record.editedAt)
  // 先に対応を登録してから読み直す。指紋は「手元に実際に入った内容」で取る:
  // 受け取った data から取ると、手元で表せない差がある限り送り返し続ける。
  upsert(db, { ...base, local_id: localId, hash: '' })
  const hash = hashData(readRecords(db, kind, ids, localId)[0]!.data)
  upsert(db, { ...base, local_id: localId, hash })
  // 重ねて読んだ同じ内容(手元で表せない差があるレコード)を、変更に数えない。
  return row === null || row.deleted === 1 || row.hash !== hash
}

// そのレコード自体の問題(形が不正・参照先が無い・一意制約)。ここで止めると、
// 1件のために以後の同期がすべて止まる。
function isRecordProblem(err: unknown): err is Error {
  if (err instanceof ZodError || err instanceof MissingParentError) return true
  return err instanceof Error && String((err as Error & { code?: unknown }).code).startsWith('SQLITE_CONSTRAINT')
}

/** 受け取った変更を手元に反映し、手元の内容が変わった件数を返す。 */
export function applyRemote(db: Database, records: readonly RemoteRecord[]): number {
  const ids = createIdMap(db)
  let changed = 0
  db.transaction(() => {
    for (const kind of KINDS) {
      for (const record of records) {
        if (record.kind !== kind) continue
        try {
          // 入れ子の transaction は SAVEPOINT。1件の失敗で他を巻き込まない。
          if (db.transaction(() => applyOne(db, ids, kind, record))()) changed++
        } catch (err) {
          if (!isRecordProblem(err)) throw err
          logger.warn('取り込めない同期レコードを飛ばしました', { kind, syncId: record.syncId, reason: err.name })
        }
      }
    }
  })()
  for (const record of records) {
    if (!isKind(record.kind) && !REMOTE_KINDS.includes(record.kind)) logger.warn('知らない種類の同期レコードを飛ばしました', { syncId: record.syncId })
  }
  return changed
}

export function countPending(db: Database): number {
  return (db.query('SELECT COUNT(*) AS n FROM sync_records WHERE dirty = 1').get() as { n: number }).n
}

export function listPending(db: Database): RemoteRecord[] {
  const ids = createIdMap(db)
  const rows = db.query('SELECT * FROM sync_records WHERE dirty = 1').all() as LedgerRow[]
  return KINDS.flatMap((kind) =>
    rows
      .filter((row) => row.kind === kind)
      .flatMap((row): RemoteRecord[] => {
        const base = { syncId: row.sync_id, kind, editedAt: row.edited_at }
        if (row.deleted === 1) return [{ ...base, deleted: true, data: {} }]
        const record = readRecords(db, kind, ids, row.local_id)[0]
        // スキャンの後に消えた・変わった行は、次のスキャンで正しい時刻が付いて
        // から送る。
        if (!record || hashData(record.data) !== row.hash) return []
        return [{ ...base, deleted: false, data: record.data }]
      })
  )
}

/** 送信中にさらに編集された行(edited_at が進んでいる)は未送信のまま残す。 */
export function markPushed(db: Database, records: readonly RemoteRecord[], accepted: ReadonlySet<string>): void {
  db.transaction(() => {
    for (const record of records) {
      if (!accepted.has(record.syncId)) continue
      db.run('UPDATE sync_records SET dirty = 0 WHERE sync_id = ? AND edited_at = ?', [record.syncId, record.editedAt])
    }
  })()
}
