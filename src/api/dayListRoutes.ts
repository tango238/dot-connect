import { Hono } from 'hono'
import * as todoRepo from '../db/todoRepo'
import { addToDayList, getDayList, removeFromDayList, reorderDayList } from '../services/dayListService'
import type { AppDependencies } from './dependencies'
import { handle, ok } from './response'
import { dayListAddSchema, dayListQuerySchema, dayListReorderSchema, idParamSchema } from './schemas'
import { parseOrThrow } from './validation'

// 「今日やることリスト」。ブラウザ UI 専用(apiTokenAuth.ts の許可リストには
// 入れていない)。
export function createDayListRoutes(deps: AppDependencies): Hono {
  const app = new Hono()

  app.get('/', (c) =>
    handle(c, async () => {
      const { date } = parseOrThrow(dayListQuerySchema, c.req.query())
      return ok(c, getDayList(deps.db, date))
    })
  )

  // todoId で既存の TODO を、title で新しい TODO を作って足す。
  app.post('/', (c) =>
    handle(c, async () => {
      const input = parseOrThrow(dayListAddSchema, await c.req.json())
      const todoId = input.todoId ?? todoRepo.create(deps.db, { title: input.title! }).id
      return ok(c, addToDayList(deps.db, input.date, todoId), 201)
    })
  )

  app.put('/order', (c) =>
    handle(c, async () => {
      const { date, todoIds } = parseOrThrow(dayListReorderSchema, await c.req.json())
      return ok(c, reorderDayList(deps.db, date, todoIds))
    })
  )

  app.delete('/:id', (c) =>
    handle(c, async () => {
      const { id } = parseOrThrow(idParamSchema, c.req.param())
      const { date } = parseOrThrow(dayListQuerySchema, c.req.query())
      return ok(c, removeFromDayList(deps.db, date, id))
    })
  )

  return app
}
