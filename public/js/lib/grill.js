// Grill: a rex session where Claude Code interviews the user to firm up a
// TODO. Which button a row shows is decided here so it stays testable.

// Returns null when the row should offer neither (done, an ordinary task
// session is already running, or the todo is already Grilled — then the
// row offers 「今日に追加」 instead; see todayButton).
export function grillButton(todo) {
  if (todo.status === 'done') return null
  // grillDir wins over sessionState: the session may have died, but the
  // result can still be applied (or the server reports the grill cancelled).
  if (todo.grillDir) {
    return {
      action: 'grilled',
      label: 'Grilled',
      title: '内容が固まったら押すと、整理した内容で TODO を更新します',
    }
  }
  if (todo.sessionState) return null
  if (isGrilled(todo)) return null
  return {
    action: 'grill',
    label: 'プロンプトを作成',
    title: 'Rex セッションで質問しながら詳細を詰めます',
  }
}

/** Grilled 済み(Grill の結果を反映した後)か。Grill 中は含めない。 */
export function isGrilled(todo) {
  return !!todo?.grilledAt && !todo.grillDir
}

/**
 * TODO 一覧の「今日に追加」: 未完了 TODO を今日やることリストに足す導線。
 * 既に入っていれば押せない印になる。セッション中・Grill 中は出さない
 * (その行には別のボタンがある)。
 * @param {object} todo
 * @param {number[]} todayIds 今日のリストにある TODO の id
 * @returns {{ registered: boolean, action?: string, label: string, title: string } | null}
 */
export function todayButton(todo, todayIds = []) {
  if (!todo || todo.status === 'done' || todo.grillDir || todo.sessionState) return null
  if (todayIds.includes(todo.id)) {
    return { registered: true, label: '今日やる', title: '今日やることリストに入っています' }
  }
  return { registered: false, action: 'add-to-today', label: '今日に追加', title: '今日やることリストに追加します' }
}
