// 「今週終わらせるタスク」の並びと自動投入(auto mode)の純粋ロジック。DOM も
// state も触らないので、テストが直接叩ける。
//
// 自動投入の約束:
//   - 提案は一度に 1 件。実行中の件数では止めない
//   - 候補は並びの上から順。投入できる TODO は「未完了・セッション無し・
//     Rex の印(TODO 側で決まる。dispatchMode.js)・作業ディレクトリあり」
//   - 投入は必ずユーザーの許可を待つ(autoRun.js が確認ダイアログを出す)。
//     ここは「次に何を提案するか」を決めるだけ。

/** id を delta(-1 / +1)だけ動かした新しい配列。端や無い id なら同じ並び。 */
export function moveId(ids, id, delta) {
  const index = ids.indexOf(id)
  const target = index + delta
  if (index === -1 || target < 0 || target >= ids.length) return [...ids]
  const next = [...ids]
  next.splice(index, 1)
  next.splice(target, 0, id)
  return next
}

/** 行の「rex / 自分」の印。Rex でやるか自分でやるかは TODO 側で決まる
 * (dispatchMode.js: 明示指定、無ければ作業ディレクトリか Grilled があれば Rex)
 * ので、目標ページでは表示するだけで切り替えない。完了行には出さない。 */
export function queueModeLabel(todo) {
  if (!todo || todo.status === 'done') return null
  return todo.queueDispatch === false
    ? { mode: 'self', label: '自分', title: '自分でやるタスク(Rex には投入しません)。Rex か自分かは TODO 側で決めます(詳細の「投入先」)' }
    : { mode: 'herdr', label: 'Rex', title: 'Rex に投入するタスク。Rex か自分かは TODO 側で決めます(詳細の「投入先」)' }
}

/** 投入できない理由。投入できるなら null。queueDispatch が false の行(自分で
 * やるタスク)は投入しない。Grill は内容を詰める手段で、投入の条件ではない。 */
export function dispatchReadiness(todo) {
  if (!todo) return 'TODO が見つかりません'
  if (todo.status === 'done') return '完了済み'
  if (todo.queueDispatch === false) return 'Rex に投入しない(自分でやる)'
  if (todo.grillDir) return 'Grill 中(Grilled を押して確定してから)'
  if (todo.sessionState) return '実行中'
  if (!todo.workspacePath) return '作業ディレクトリ未設定'
  return null
}

/**
 * 並び(queueTodos: 実行順)から、次に提案する TODO と、見送る TODO の理由。
 * @param {object[]} queueTodos 実行順の TODO(最新の state から引いたもの)
 * @param {Set<number>} skippedIds この起動中にユーザーが「スキップ」した id
 */
export function autoRunPlan(queueTodos, skippedIds = new Set()) {
  let candidate = null
  const waiting = []
  let running = 0
  let done = 0
  for (const todo of queueTodos) {
    if (todo.status === 'done') {
      done++
      continue
    }
    if (todo.sessionState && !todo.grillDir) running++
    const reason = skippedIds.has(todo.id) ? 'スキップ済み(この起動中)' : dispatchReadiness(todo)
    if (reason === null) {
      if (candidate === null) candidate = todo
    } else if (!todo.sessionState || todo.grillDir) {
      waiting.push({ todo, reason })
    }
  }
  return { candidate, waiting, running, done }
}
