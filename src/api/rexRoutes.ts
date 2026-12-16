import { Hono } from 'hono'
import { syncStatuses } from '../rex/statusSync'
import { logger } from '../logger'
import { BadRequestError } from '../services/errors'
import { startAdhocSession, startSkillSession } from '../services/skillSessionService'
import type { AppDependencies } from './dependencies'
import { handle, ok, fail } from './response'

function logRexUnreachable(context: string, err: unknown): void {
  logger.warn(`rex ${context} failed`, {
    message: err instanceof Error ? err.message : String(err),
  })
}

export function createRexRoutes(deps: AppDependencies): Hono {
  const app = new Hono()

  app.get('/compatibility', (c) => handle(c, async () => {
    if (!deps.rexCompatibility) return fail(c, 500, 'Rex確認機能が初期化されていません')
    return ok(c, await deps.rexCompatibility.check())
  }))
  app.post('/compatibility/check', (c) => handle(c, async () => {
    if (!deps.rexCompatibility) return fail(c, 500, 'Rex確認機能が初期化されていません')
    return ok(c, await deps.rexCompatibility.check(true))
  }))

  app.post('/sync', (c) => {
    return handle(c, async () => {
      try {
        const result = await syncStatuses(deps.db, deps.rex)
        return ok(c, { updatedCount: result.updatedCount, connected: true })
      } catch (err) {
        logRexUnreachable('sync', err)
        return ok(c, { updatedCount: 0, connected: false })
      }
    })
  })

  // 「プロンプトから複数登録」: /dot-connect を打ち込んだ Claude Code の
  // セッションを開く。「対応してから登録」: テンポラリディレクトリで素の
  // Claude Code を開く(どちらも skillSessionService.ts)。TODO に属さないので
  // /todos ではなくここ。Rex を使うので macOS 限定。
  const sessionOptions = () => {
    if (deps.platform !== 'darwin') {
      throw new BadRequestError('この機能は macOS でのみ利用できます')
    }
    return {
      claudeBin: deps.claudeBin,
      claudeSkillsDir: deps.claudeSkillsDir,
      notesDir: deps.notesDir,
      agentReadyTimeoutMs: deps.dispatchAgentReadyTimeoutMs,
      pollIntervalMs: deps.dispatchPollIntervalMs,
      sleep: deps.dispatchSleep,
      settleMs: deps.dispatchSettleMs,
    }
  }
  app.post('/skill-session', (c) => handle(c, async () => {
    return ok(c, await startSkillSession(deps.rex, sessionOptions()))
  }))
  app.post('/adhoc-session', (c) => handle(c, async () => {
    return ok(c, await startAdhocSession(deps.rex, { ...sessionOptions(), tempRoot: deps.adhocTempRoot }))
  }))

  app.get('/status', (c) => {
    return handle(c, async () => {
      try {
        const snapshot = await deps.rex.snapshot()
        return ok(c, { connected: true, totalPanes: snapshot.panes.length })
      } catch (err) {
        logRexUnreachable('status check', err)
        return ok(c, { connected: false, totalPanes: 0 })
      }
    })
  })

  return app
}
