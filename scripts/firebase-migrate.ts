// SQLite の TODO・マイルストーンなどを Firestore に移す。手順は docs/firebase.md。
//
//   bun run scripts/firebase-migrate.ts --db <パス>             件数だけの予行
//   bun run scripts/firebase-migrate.ts --db <パス> --execute   本実行
//
// 接続コードは実行中に尋ねる(シェルの履歴に残さないため、引数では受けない)。
// 何度実行しても重複しない。途中で止まったら、もう一度実行すれば続きから送る。
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { previewMigration, runMigration, type Counts } from '../src/cloud/migrate'
import type { Kind } from '../src/cloud/records'

const LABELS: Record<Kind, string> = {
  label: 'ラベル',
  milestone: 'マイルストーン',
  todo: 'TODO',
  comment: '作業ログ',
  pullRequest: 'PRリンク',
  day: '今日やることリストの行',
}

const DESKTOP_DB = join(homedir(), 'Library', 'Application Support', 'net.tech-square.dot-connect', 'dot-connect.db')

function print(line = ''): void {
  process.stdout.write(`${line}\n`)
}

function printCounts(local: Counts, remote?: Counts): void {
  for (const [kind, label] of Object.entries(LABELS) as [Kind, string][]) {
    print(`  ${label}: ${local[kind]}件${remote ? ` → Firestore ${remote[kind]}件` : ''}`)
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { db: { type: 'string', default: DESKTOP_DB }, execute: { type: 'boolean', default: false } },
  })
  const dbPath = resolve(values.db)
  print(`対象のDB: ${dbPath}`)

  print('移す件数:')
  printCounts(previewMigration(dbPath))
  if (!values.execute) {
    print('\n予行のみです。何も変更していません。移すには --execute を付けてください。')
    return
  }

  const code = prompt('\n接続コード(登録済みなら空のまま Enter):')?.trim() || null
  const result = await runMigration(dbPath, code)
  print(`\nバックアップ: ${result.backupPath}`)
  print('照合:')
  printCounts(result.local, result.remote)
  if (result.mismatched > 0) {
    throw new Error(`${result.mismatched}件が一致しません。もう一度実行してください(重複はしません)`)
  }
  print('\n完了しました。すべて一致しています。')
}

main().catch((err: unknown) => {
  process.stderr.write(`失敗しました: ${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
})
