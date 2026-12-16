// Rex に投入する TODO か、自分でやる TODO か —— TODO 側で決める。
// 週の一覧(目標ページ)の「Rex」「自分」の印はこの判定の写し。
// サーバー側の同じ判定は src/services/weekQueueService.ts の queueDispatchFor。
//
//   dispatchMode 'herdr' / 'self' … 詳細の「投入先」で明示したもの(最優先)
//   null(自動)                    … 作業ディレクトリがあるか Grilled 済みなら Rex、
//                                   どちらも無ければ自分
// DOM も state も触らない。

/** 詳細の「投入先」select の選択肢。value '' が自動(dispatchMode null)。 */
export const DISPATCH_MODE_OPTIONS = [
  { value: '', label: '自動' },
  { value: 'herdr', label: 'Rex に投入' },
  { value: 'self', label: '自分でやる' },
]

/**
 * @returns {{ rex: boolean, mode: 'herdr'|'self'|'auto', reason: string } | null}
 *   rex: 投入する対象か。mode: 明示なら 'herdr'/'self'、自動なら 'auto'。
 */
export function dispatchDecision(todo) {
  if (!todo) return null
  if (todo.dispatchMode === 'herdr') return { rex: true, mode: 'herdr', reason: 'Rex に投入すると指定' }
  if (todo.dispatchMode === 'self') return { rex: false, mode: 'self', reason: '自分でやると指定' }
  if (todo.workspacePath) return { rex: true, mode: 'auto', reason: '作業ディレクトリあり' }
  if (todo.grilledAt) return { rex: true, mode: 'auto', reason: 'Grilled 済み' }
  return { rex: false, mode: 'auto', reason: '作業ディレクトリも Grilled も無し' }
}

/** Rex に投入する TODO か(「目標に登録」で Rex の印になるか)。 */
export function isRexTask(todo) {
  return dispatchDecision(todo)?.rex === true
}

/** 自動のときに select の横に出す補足。明示なら不要なので null。 */
export function dispatchModeNote(todo) {
  const d = dispatchDecision(todo)
  if (!d || d.mode !== 'auto') return null
  return `いまは ${d.rex ? 'Rex' : '自分'}(${d.reason})`
}

/** 保存後のトースト用ラベル。 */
export function dispatchModeLabel(value) {
  return DISPATCH_MODE_OPTIONS.find((o) => o.value === (value ?? ''))?.label ?? '自動'
}
