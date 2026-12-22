// 自動投入(auto mode): 「今日やることリスト」の上から順に、
// Rex への投入を 1 件ずつ提案する。提案は確認ダイアログで、ユーザーが
// 「投入する」を押したときだけ投入する —— 勝手に始めると Rex 側で権限の
// 確認に引っかかることがあるため、通知して許可をもらうのが約束。
//
// 動く条件は lib/dayList.js の autoRunPlan が決める(未完了・セッション無し・
// Rex の印・作業ディレクトリあり)。
//
// 今日の並びは state.dayList(dayList.js が読んで置く)を見る。どのページを
// 見ていても動くよう、state の変化と 30 秒おきの tick で読み直す。

import { api } from './api.js'
import { refreshTodos } from './data.js'
import { shouldWarnAboutDelivery } from './lib/dispatchResult.js'
import { workspacePathListHtml } from './lib/todoFormFields.js'
import { autoRunPlan, visibleTodos } from './lib/dayList.js'
import { getState, setState, subscribe } from './state.js'
import { $, escapeHtml, toast, toastError, todayIso, toastWarning } from './utils.js'
import { DAY_LIST_CHANGED_EVENT, refreshTodayList } from './dayList.js'

const LIST_POLL_MS = 30_000

// この起動中に「スキップ」した id。再起動で忘れる(また提案される)。
const skipped = new Set()
// 開いている提案(todo の id)。一度に 1 件しか出さない。
let proposal = null
let dispatching = false

function queueTodosLive() {
  const { dayList, todos } = getState()
  if (!dayList || dayList.date !== todayIso()) return []
  return visibleTodos(dayList.entries, todos, dayList.date)
}

function isEnabled() {
  return getState().settings?.autoRunEnabled === true
}

function otherModalOpen() {
  return !!document.querySelector('.modal-backdrop:not([hidden]):not(#auto-run-backdrop)')
}

function renderDialog() {
  const backdrop = $('#auto-run-backdrop')
  if (proposal === null) {
    backdrop.hidden = true
    return
  }
  const todo = queueTodosLive().find((t) => t.id === proposal)
  if (!todo) {
    proposal = null
    backdrop.hidden = true
    return
  }
  const plan = autoRunPlan(queueTodosLive(), skipped)
  backdrop.hidden = false
  $('#auto-run-dialog').innerHTML = `
    <div class="modal-head">
      <h2>自動投入: 次の TODO を Rex に投入しますか？</h2>
      <button type="button" class="btn btn-ghost" data-action="auto-skip" aria-label="閉じる(スキップ)">×</button>
    </div>
    <div class="modal-sub">「今日やること」の上から順に選んだ TODO です。投入すると Rex に新しいセッションが開き、Claude Code がこの TODO に取りかかります。</div>
    <div class="auto-run-todo">
      <div class="auto-run-title"><span class="todo-id">#${todo.id}</span> ${escapeHtml(todo.title)}</div>
      <div class="auto-run-meta">
        <span>作業ディレクトリ: <code>${escapeHtml(todo.workspacePath ?? '')}</code></span>
        ${todo.additionalWorkspacePaths?.length ? `<span>追加の作業ディレクトリ: ${workspacePathListHtml(todo.additionalWorkspacePaths)}</span>` : ''}
        <span>モデル: <code>${escapeHtml(todo.model ?? '既定')}</code></span>
        <span>実行中 ${plan.running}</span>
      </div>
    </div>
    <div class="modal-footer">
      <button type="button" class="btn btn-accent" data-action="auto-approve" ${dispatching ? 'disabled' : ''}>${dispatching ? '投入中…' : '▶ 投入する'}</button>
      <button type="button" class="btn" data-action="auto-skip" ${dispatching ? 'disabled' : ''}>今回はスキップ</button>
      <button type="button" class="btn btn-ghost" data-action="auto-stop" ${dispatching ? 'disabled' : ''}>自動投入を止める</button>
    </div>`
}

function notifyProposal(todo) {
  toast(`自動投入の確認: #${todo.id} ${escapeHtml(todo.title)} を Rex に投入します。ダイアログで許可してください`)
  // 画面を見ていないときのために OS の通知も出す(許可済みのときだけ。
  // 許可を求めるのはユーザー操作の中でないと弾かれるので、ここでは求めない)。
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
      new Notification('dot-connect: 自動投入の確認', { body: `#${todo.id} ${todo.title} を Rex に投入します。許可してください` })
    }
  } catch {
    // 通知が使えない環境(Tauri の WebView など)では黙って諦める。
  }
}

function maybePropose() {
  if (!isEnabled()) {
    if (proposal !== null && !dispatching) {
      proposal = null
      renderDialog()
    }
    return
  }
  const plan = autoRunPlan(queueTodosLive(), skipped)
  if (proposal !== null) {
    // 提案中の TODO が(別の手で投入されるなどして)候補でなくなったら閉じる。
    if (!dispatching && plan.candidate?.id !== proposal) {
      proposal = null
      renderDialog()
    } else {
      renderDialog()
    }
    return
  }
  if (!plan.candidate || otherModalOpen()) return
  proposal = plan.candidate.id
  renderDialog()
  notifyProposal(plan.candidate)
}

async function approve() {
  if (proposal === null || dispatching) return
  const id = proposal
  const todo = queueTodosLive().find((t) => t.id === id)
  dispatching = true
  renderDialog()
  try {
    const result = await api.dispatchTodo(id, {})
    if (shouldWarnAboutDelivery(result)) {
      toastWarning(`「${todo?.title ?? `#${id}`}」を投入しましたが、プロンプトの到達を確認できませんでした。セッションを開いて確認してください。`)
    } else {
      toast(`「${escapeHtml(todo?.title ?? `#${id}`)}」を Rex に投入しました`)
    }
    proposal = null
    await refreshTodos()
  } catch (err) {
    // 失敗した TODO はこの起動中は飛ばす —— 同じ失敗を繰り返し提案しない。
    skipped.add(id)
    proposal = null
    toastError(`自動投入に失敗しました: ${err.message}(#${id} は以後スキップします)`)
  } finally {
    dispatching = false
    renderDialog()
    maybePropose()
  }
}

function skip() {
  if (proposal === null || dispatching) return
  skipped.add(proposal)
  proposal = null
  renderDialog()
  maybePropose()
}

async function stop() {
  if (dispatching) return
  proposal = null
  renderDialog()
  try {
    const settings = await api.updateSettings({ autoRunEnabled: false })
    setState({ settings })
    toast('自動投入を止めました')
  } catch (err) {
    toastError(err.message)
  }
}

export function initAutoRun() {
  $('#auto-run-dialog').addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-action]')
    if (!btn) return
    if (btn.dataset.action === 'auto-approve') void approve()
    else if (btn.dataset.action === 'auto-skip') skip()
    else if (btn.dataset.action === 'auto-stop') void stop()
  })
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && proposal !== null && !dispatching) skip()
  })
  document.addEventListener(DAY_LIST_CHANGED_EVENT, () => void refreshTodayList())
  subscribe(() => maybePropose())
  // 起動直後に今日のリストを読み(TODO 一覧の「今日に追加」の判定にも使う)、
  // 以降は 30 秒おきに読み直す(日付が変わっても追従する)。
  void refreshTodayList()
  setInterval(() => void refreshTodayList(), LIST_POLL_MS)
}
