import { Database } from 'bun:sqlite'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDatabase } from '../db/database'
import { createCloudSync } from './cloudSync'
import { loadConnection, parseConnectionCode, type CloudConnection } from './connection'
import { createFirestoreRemote, type CloudRemote } from './firestoreRemote'
import { createIdMap, scanLocalChanges } from './ledger'
import { KINDS, hashData, readRecords, type Kind } from './records'

// SQLite → Firestore の初回移行(scripts/firebase-migrate.ts の中身)。
// 送る処理は普段の同期そのもの。ここが足すのは、前後の安全確認だけ:
// バックアップ・件数の予行・移行後の照合。

export type Counts = Readonly<Record<Kind, number>>

function emptyCounts(): Record<Kind, number> {
  return { label: 0, milestone: 0, todo: 0, comment: 0, pullRequest: 0, day: 0 }
}

function countLocal(db: Database): Counts {
  const ids = createIdMap(db)
  const counts = emptyCounts()
  for (const kind of KINDS) counts[kind] = readRecords(db, kind, ids).length
  return counts
}

/** 動いているサーバーの WAL に残った分も含めた、1ファイルの写しを作る。 */
export function backupDatabase(dbPath: string, destination: string): void {
  // 無いパスを開くと空の DB ができ、「0件を移行しました」になってしまう。
  if (!existsSync(dbPath)) throw new Error(`DB が見つかりません: ${dbPath}`)
  const db = new Database(dbPath, { readwrite: true })
  try {
    db.run('VACUUM INTO ?', [destination])
  } finally {
    db.close()
  }
}

/** 送る件数を数える。写しの上で行い、元の DB には何も書かない。 */
export function previewMigration(dbPath: string): Counts {
  const dir = mkdtempSync(join(tmpdir(), 'dot-connect-migrate-'))
  try {
    const copy = join(dir, 'preview.db')
    backupDatabase(dbPath, copy)
    const db = createDatabase(copy)
    try {
      return countLocal(db)
    } finally {
      db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export interface MigrationResult {
  readonly backupPath: string
  readonly local: Counts
  readonly remote: Counts
  /** 内容まで一致しなかった件数(片方にしか無いものを含む)。0 なら成功。 */
  readonly mismatched: number
}

export interface MigrationOptions {
  readonly createRemote?: (connection: CloudConnection) => CloudRemote
  readonly now?: () => Date
}

/**
 * @param code 接続コード。null なら DB に登録済みの接続を使う(やり直し用)
 */
export async function runMigration(dbPath: string, code: string | null, options: MigrationOptions = {}): Promise<MigrationResult> {
  // コードの打ち間違いは、何も作らないうちに落とす。
  if (code !== null) parseConnectionCode(code)
  const now = options.now ?? (() => new Date())
  const stamp = now().toISOString().replace(/[-:.]/g, '')
  const backupPath = `${dbPath.replace(/\.db$/, '')}.backup-${stamp}.db`
  // createDatabase はスキーマを更新するので、必ずその前に取る。
  backupDatabase(dbPath, backupPath)

  const db = createDatabase(dbPath)
  try {
    const makeRemote = options.createRemote
    const sync = createCloudSync(db, makeRemote ? { createRemote: (connection) => makeRemote(connection) } : {})
    const status = code === null ? await sync.syncNow() : await sync.connect(code)
    if (!status.connected) throw new Error('接続コードが登録されていません。接続コードを指定してください')
    if (status.error !== null) throw new Error(status.error)

    // 照合は同期の台帳を信用せず、クラウドを最初から読み直して比べる。
    const connection = loadConnection(db)!
    const { records } = await (makeRemote ?? createFirestoreRemote)(connection).pull(null)
    scanLocalChanges(db, now().getTime())
    const ids = createIdMap(db)
    const remote = emptyCounts()
    const remoteHashes = new Map<string, string>()
    for (const record of records) {
      if (record.deleted) continue
      remote[record.kind as Kind]++
      remoteHashes.set(record.syncId, hashData(record.data))
    }
    let mismatched = 0
    for (const kind of KINDS) {
      for (const record of readRecords(db, kind, ids)) {
        const syncId = ids.toSync(kind, record.localId)!
        if (remoteHashes.get(syncId) !== hashData(record.data)) mismatched++
        remoteHashes.delete(syncId)
      }
    }
    return { backupPath, local: countLocal(db), remote, mismatched: mismatched + remoteHashes.size }
  } finally {
    db.close()
  }
}
