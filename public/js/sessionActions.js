// TODO のセッション操作(TODO 一覧と今日やることリストで共通)。

import { api } from './api.js'
import { refreshBoth, refreshTodos } from './data.js'
import { toast, toastError, toastWarning } from './utils.js'

export async function openSession(id) {
  try {
    await api.openTodoSession(id)
    toast('Rex セッションを前面化しました')
    await refreshTodos()
  } catch (err) {
    toastError(err.message)
  }
}

export async function grillTodo(id) {
  try {
    await api.grillTodo(id)
    toast('Grill セッションを開始しました')
    await refreshBoth()
  } catch (err) {
    toastError(err.message)
  }
}

// The server waits (up to ~90 s) for the interview's result file, so the
// caller keeps the button busy for the duration.
export async function finishGrill(id) {
  try {
    await api.finishGrill(id)
    toast('Grill の結果で TODO を更新しました')
    await refreshBoth()
  } catch (err) {
    const code = err.extra?.code
    if (code === 'grill_result_pending' || code === 'grill_cancelled') {
      toastWarning(err.message)
      // A cancelled grill clears grillDir; re-render so the row says "Grill".
      await refreshTodos()
    } else {
      toastError(err.message)
    }
  }
}
