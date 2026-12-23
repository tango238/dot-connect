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
  app.post('/run', (c) => handle(c, async () => ok(c, await deps.cloudSync.syncNow())))
  return app
}
