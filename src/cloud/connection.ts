import type { Database } from 'bun:sqlite'
import { z } from 'zod'
import * as appSettingsRepo from '../db/appSettingsRepo'
import { BadRequestError } from '../services/errors'

// Firebase への接続情報。スマホ用 Web 画面(mobile/)が「Mac と接続」で発行する
// 接続コードを、設定画面か移行スクリプトに貼って登録する。
//
// Mac 側で Google ログインの画面を出さないのは、Google がアプリ内蔵の WebView
// でのログインを拒否するため。refreshToken を持つので、コードはパスワードと同じ
// 扱い: ログにも API の応答にも出さない。

const CONNECTION_KEY = 'cloud_connection'
const OWNER_KEY = 'cloud_owner'
const CURSOR_KEY = 'cloud_cursor'
const CODE_PREFIX = 'dc1.'

const connectionSchema = z.object({
  // URL のパスに入るので、形を絞っておく。
  projectId: z.string().regex(/^[a-z0-9-]{4,40}$/),
  apiKey: z.string().regex(/^[\w-]{4,200}$/),
  uid: z.string().regex(/^[\w-]{1,128}$/),
  email: z.string().max(320).default(''),
  refreshToken: z.string().min(1).max(4000),
})

export type CloudConnection = z.infer<typeof connectionSchema>

const INVALID_CODE_MESSAGE = '接続コードの形式が正しくありません。Web画面の「Macと接続」でコピーし直してください'

export function parseConnectionCode(raw: string): CloudConnection {
  const code = raw.trim()
  if (!code.startsWith(CODE_PREFIX)) throw new BadRequestError(INVALID_CODE_MESSAGE)
  try {
    const json = Buffer.from(code.slice(CODE_PREFIX.length), 'base64url').toString('utf8')
    return connectionSchema.parse(JSON.parse(json))
  } catch {
    // zod / JSON のメッセージには入力(トークン)が混ざりうるので出さない。
    throw new BadRequestError(INVALID_CODE_MESSAGE)
  }
}

export function loadConnection(db: Database): CloudConnection | null {
  const raw = appSettingsRepo.get(db, CONNECTION_KEY)
  if (raw === null) return null
  try {
    return connectionSchema.parse(JSON.parse(raw))
  } catch {
    return null
  }
}

/**
 * 接続先を保存する。前回と別のプロジェクト・アカウントなら台帳を捨て、
 * 全件を新しい接続先へ送り直す(同じなら続きから)。
 */
export function saveConnection(db: Database, connection: CloudConnection): void {
  const owner = `${connection.projectId}/${connection.uid}`
  db.transaction(() => {
    if (appSettingsRepo.get(db, OWNER_KEY) !== owner) {
      db.run('DELETE FROM sync_records')
      appSettingsRepo.remove(db, CURSOR_KEY)
      appSettingsRepo.set(db, OWNER_KEY, owner)
    }
    appSettingsRepo.set(db, CONNECTION_KEY, JSON.stringify(connection))
  })()
}

/** 接続だけを外す。台帳は残すので、同じ接続先につなぎ直せば続きから同期する。 */
export function removeConnection(db: Database): void {
  appSettingsRepo.remove(db, CONNECTION_KEY)
}

export function loadCursor(db: Database): string | null {
  return appSettingsRepo.get(db, CURSOR_KEY)
}

export function saveCursor(db: Database, cursor: string): void {
  appSettingsRepo.set(db, CURSOR_KEY, cursor)
}
