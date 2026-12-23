// スマホ用 Web 画面(mobile/)を Firebase Hosting に置ける形にまとめる。
// `firebase deploy` の前に自動で走る(firebase.json の predeploy)。
import { cpSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dir, '..')
const dist = resolve(root, 'mobile/dist')

rmSync(dist, { recursive: true, force: true })
cpSync(resolve(root, 'mobile/static'), dist, { recursive: true })
const result = await Bun.build({
  entrypoints: [resolve(root, 'mobile/src/app.js')],
  outdir: dist,
  target: 'browser',
  minify: true,
})
if (!result.success) {
  for (const log of result.logs) process.stderr.write(`${log}\n`)
  process.exit(1)
}
process.stdout.write(`built: ${dist}\n`)
