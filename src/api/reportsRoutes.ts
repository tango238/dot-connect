import { Hono } from 'hono'
import { formatLocalDate, mostRecentMonday } from '../services/localDate'
import { computeWeeklyStats } from '../services/reportStatsService'
import type { AppDependencies } from './dependencies'
import { handle, ok } from './response'
import { optionalWeekStartQuerySchema } from './schemas'
import { parseOrThrow } from './validation'

export function createReportsRoutes(deps: AppDependencies): Hono {
  const app = new Hono()

  // 数値は毎回 DB から集計して返す。
  app.get('/weekly/stats', (c) => {
    return handle(c, async () => {
      const { weekStart } = parseOrThrow(optionalWeekStartQuerySchema, c.req.query())
      const now = new Date()
      return ok(c, computeWeeklyStats(deps.db, weekStart ?? mostRecentMonday(now), formatLocalDate(now)))
    })
  })

  return app
}
