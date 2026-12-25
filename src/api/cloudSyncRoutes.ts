import { Hono } from 'hono'
import type { AppDependencies } from './dependencies'
import { handle, ok } from './response'
import { connectCloudSyncSchema } from './schemas'
import { parseOrThrow } from './validation'

// スマホ同期(Firestore)の接続と状態。設定画面だけが使う。
export function createCloudSyncRoutes(deps: AppDependencies): Hono {
  const app = new Hono()
  app.get('/', (c) => handle(c, async () => ok(c, deps.cloudSync.status())))
  app.post('/connect', (c) =>
    handle(c, async () => {
      const { code } = parseOrThrow(connectCloudSyncSchema, await c.req.json())
      return ok(c, await deps.cloudSync.connect(code))
    })
  )
  app.post('/disconnect', (c) => handle(c, async () => ok(c, await deps.cloudSync.disconnect())))
  // 信頼した端末は、この Mac での確認なしに Rex へ投入できる。
  for (const [action, trusted] of [['trust', true], ['revoke', false]] as const) {
    app.post(`/devices/:fingerprint/${action}`, (c) =>
      handle(c, async () => ok(c, deps.cloudSync.setDeviceTrusted(c.req.param('fingerprint'), trusted)))
    )
  }
  app.post('/run', (c) => handle(c, async () => ok(c, await deps.cloudSync.syncNow())))
  return app
}
