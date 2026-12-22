import type { Database } from 'bun:sqlite'
import * as appSettingsRepo from '../db/appSettingsRepo'

// 自動投入(auto mode)の設定。有効なら、画面側(autoRun.js)が「今週終わらせる
// タスク」の並びの上から順に、rex への投入を 1 件ずつ提案する。投入そのものは
// 必ずユーザーの許可を待つ(勝手に始めると Rex 側で権限の確認に引っかかることが
// あるため)ので、サーバー側は値を持つだけで、何も自動では動かさない。

export const AUTO_RUN_ENABLED_KEY = 'auto_run_enabled'

export interface AutoRunSettings {
  readonly enabled: boolean
}

export function resolveAutoRun(db: Database): AutoRunSettings {
  return { enabled: appSettingsRepo.get(db, AUTO_RUN_ENABLED_KEY) === '1' }
}
