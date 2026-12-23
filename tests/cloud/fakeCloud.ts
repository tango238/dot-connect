import type { CloudRemote, RemoteRecord } from '../../src/cloud/firestoreRemote'

// メモリ上の Firestore。firestore.rules と同じく、古い編集の書き込みを拒む。
export class FakeCloud implements CloudRemote {
  readonly docs = new Map<string, RemoteRecord & { seq: number }>()
  private seq = 0
  offline = false
  pushed: RemoteRecord[] = []
  beforePush: (() => void) | null = null

  put(record: RemoteRecord): boolean {
    const current = this.docs.get(record.syncId)
    if (current && record.editedAt < current.editedAt) return false
    this.docs.set(record.syncId, { ...structuredClone(record), seq: ++this.seq })
    return true
  }

  async pull(cursor: string | null) {
    if (this.offline) throw new Error('Firebase に接続できません')
    const since = Number(cursor ?? 0) || 0
    return { records: [...this.docs.values()].filter((d) => d.seq > since), cursor: String(this.seq) }
  }

  async push(records: readonly RemoteRecord[]) {
    if (this.offline) throw new Error('Firebase に接続できません')
    this.beforePush?.()
    this.pushed.push(...records)
    return new Set(records.filter((r) => this.put(r)).map((r) => r.syncId))
  }

  only(kind: string): RemoteRecord {
    const found = this.all(kind)
    if (found.length !== 1) throw new Error(`expected one ${kind}, got ${found.length}`)
    return found[0]!
  }

  all(kind: string): RemoteRecord[] {
    return [...this.docs.values()].filter((d) => d.kind === kind && !d.deleted)
  }
}

export function connectionCode(overrides: Record<string, unknown> = {}): string {
  const connection = { projectId: 'demo-test', apiKey: 'fake-key', uid: 'user1', email: 'me@example.com', refreshToken: 'secret-token', ...overrides }
  return `dc1.${Buffer.from(JSON.stringify(connection)).toString('base64url')}`
}
