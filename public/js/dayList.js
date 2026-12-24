// スケジュールページの「今日やることリスト」。一日の始めに作り、足す・並べ替える・
// 外す。足し方は、タイトルを入れて新しい TODO を作るか、下の候補から選ぶ。
//
// 行(entries)はサーバー(day_list)が正で、行の中身は state.todos から引く ——
// 10 秒ポーリングや SSE で状態が動けば、そのまま反映される。今日の分は
// state.dayList にも置く(TODO 一覧の「今日に追加」と autoRun.js が読む)。
// 追加欄と検索欄は index.html の固定マークアップで、描き直しで消えない。

import { api } from './api.js'
import { refreshTodos, toggleTodoComplete } from './data.js'
import { dispatchDisabledReason, sessionFocusDisabledReason } from './lib/capabilities.js'
import { needsCompletionConfirm } from './lib/completionConfirm.js'
import { autoRunPlan, candidateGroups, moveId, queueModeLabel, visibleTodos } from './lib/dayList.js'
import { dueBadge } from './lib/dueBadge.js'
import { grillButton } from './lib/grill.js'
import { priorityBadge } from './lib/priority.js'
import { formatTimeRange, hasSchedule } from './lib/schedule.js'
import { SESSION_LABEL } from './lib/todoDetail.js'
import { openPromptDialog } from './promptDialog.js'
import { finishGrill, grillTodo, openSession } from './sessionActions.js'
import { getState, setState } from './state.js'
import { openTodoDetail } from './todoDetailDialog.js'
import { $, escapeHtml, toast, toastError, todayIso, twoStepConfirm, withButtonBusy } from './utils.js'

export const DAY_LIST_CHANGED_EVENT = 'dotconnect:day-list-changed'

// 表示中の日のリスト。date が無い間は未取得。
let view = { date: null, entries: [], previous: null, loaded: false, busy: false }

function publishIfToday(data) {
  if (data.date !== todayIso()) return
  const next = { date: data.date, entries: data.entries, previous: data.previous }
  if (JSON.stringify(getState().dayList) !== JSON.stringify(next)) setState({ dayList: next })
}

function apply(data) {
  if (data.date === view.date) view = { ...view, entries: data.entries, previous: data.previous, loaded: true }
  publishIfToday(data)
}

/** 今日のリストを読み直す(表示中の日とは別。他の画面や MCP の変更を拾う)。 */
export async function refreshTodayList() {
  try {
    apply(await api.getDayList(todayIso()))
    renderDayList()
  } catch {
    // 次の tick でまた試す。
  }
}

/** 表示する日を切り替えて読み込む。 */
export async function loadDayList(date) {
  view = { date, entries: [], previous: null, loaded: false, busy: false }
  renderDayList()
  try {
    const data = await api.getDayList(date)
    if (view.date !== date) return
    apply(data)
  } catch (err) {
    if (view.date !== date) return
    toastError(`やることリストを取得できませんでした: ${err.message}`)
  }
  renderDayList()
}

/** TODO 一覧の「今日に追加」と、タイムラインの予定入力から。 */
export async function addTodoToDay(date, todoId) {
  apply(await api.addToDayList(date, { todoId }))
  renderDayList()
  document.dispatchEvent(new CustomEvent(DAY_LIST_CHANGED_EVENT))
}

/** 今日のリストに載っている TODO の id(TODO 一覧のボタンの出し分け用)。 */
export function todayListIds() {
  const { dayList, todos } = getState()
  if (!dayList || dayList.date !== todayIso()) return []
  return visibleTodos(dayList.entries, todos, dayList.date).map((t) => t.id)
}

function listed() {
  return view.loaded ? visibleTodos(view.entries, getState().todos, view.date) : []
}

async function mutate(run) {
  if (view.busy || !view.loaded) return
  view = { ...view, busy: true }
  renderDayList()
  try {
    apply(await run(view.date))
  } catch (err) {
    toastError(err.message)
  } finally {
    view = { ...view, busy: false }
    renderDayList()
    document.dispatchEvent(new CustomEvent(DAY_LIST_CHANGED_EVENT))
  }
}

function statusBadges(todo, isToday) {
  if (todo.status === 'done') return ''
  const mode = queueModeLabel(todo)
  const modeHtml = `<span class="queue-mode ${mode.mode}" title="${escapeHtml(mode.title)}">${escapeHtml(mode.label)}</span>`
  const session = todo.sessionState
    ? `<span class="sess ${escapeHtml(todo.sessionState)}"><span class="s-dot"></span>${escapeHtml(SESSION_LABEL[todo.sessionState] ?? todo.sessionState)}</span>`
    : ''
  if (!isToday) return modeHtml + session
  const button = (action, label, { primary = false, title = '', disabled = false } = {}) =>
    `<button type="button" class="btn ${primary ? 'btn-accent' : 'btn-ghost'} queue-dispatch" data-action="${action}" data-id="${todo.id}" ${disabled ? 'disabled' : ''} title="${escapeHtml(title)}">${label}</button>`
  // セッション中・Grill 中の行: 開く、または Grilled で確定する。
  const grill = grillButton(todo)
  const focusReason = sessionFocusDisabledReason(getState().capabilities)
  const open = todo.sessionState
    ? button('day-open-session', 'セッションを開く', { title: focusReason ?? '', disabled: !!focusReason })
    : ''
  if (todo.grillDir) return `${modeHtml}${session}${open}${button('day-grilled', grill.label, { primary: true, title: grill.title })}`
  if (todo.sessionState) return modeHtml + session + open
  const prompt = grill ? button('day-grill', grill.label, { title: grill.title }) : ''
  // 自分でやる TODO は「開始」で実績を記録する。
  if (todo.queueDispatch === false) {
    const start = todo.startedAt
      ? `<span class="queue-wait">開始済み</span>`
      : button('day-start', '▶ 開始', { title: '取りかかった時刻を記録します' })
    return `${modeHtml}${prompt}${start}`
  }
  // 手動投入。作業ディレクトリが未設定なら投入の画面で指定する。Rex が無い
  // 環境では押せない(理由をホバーで)。
  const disabled = dispatchDisabledReason(getState().capabilities)
  return `${modeHtml}${prompt}${button('day-dispatch', '▶ 投入', {
    primary: true,
    disabled: !!disabled,
    title: disabled ?? 'Rex に投入します(プロンプト・作業ディレクトリ・モデルを確認してから)',
  })}`
}

function msChip(todo) {
  if (!todo.milestoneId) return ''
  const color = escapeHtml(todo.milestoneColor ?? '#6ca4f8')
  return `<span class="ms-chip" style="color:${color};background:color-mix(in srgb, ${color} 14%, transparent)"><span class="ms-dot" style="background:${color}"></span>${escapeHtml(todo.milestoneTitle)}</span>`
}

function badges(todo) {
  const prio = priorityBadge(todo)
  const due = dueBadge(todo.dueDate, view.date)
  return `${prio ? `<span class="prio-badge ${prio.className}" title="${prio.title}">${prio.label}</span>` : ''}${msChip(todo)}${
    due && todo.status !== 'done' && todo.dueDate !== view.date ? `<span class="due-badge ${due.className}">${escapeHtml(due.label)}</span>` : ''
  }`
}

function rowHtml(todo, index, count, isToday) {
  const done = todo.status === 'done'
  const busy = view.busy ? 'disabled' : ''
  const time = hasSchedule(todo) && todo.scheduledStart.slice(0, 10) === view.date
    ? `<span class="day-due-time" title="この日の予定">${escapeHtml(formatTimeRange(todo))}</span>`
    : ''
  return `<div class="queue-row ${done ? 'd' : ''}">
    <div class="queue-order">
      <button type="button" class="btn btn-ghost" data-action="day-up" data-id="${todo.id}" title="上へ" ${index === 0 || busy ? 'disabled' : ''}>↑</button>
      <button type="button" class="btn btn-ghost" data-action="day-down" data-id="${todo.id}" title="下へ" ${index === count - 1 || busy ? 'disabled' : ''}>↓</button>
    </div>
    <button type="button" class="todo-check ${done ? 'checked' : ''}" data-action="day-complete" data-id="${todo.id}" title="${done ? '未完了に戻す' : '完了にする'}" aria-label="${done ? '未完了に戻す' : '完了にする'}">✔</button>
    <button type="button" class="queue-title" data-action="open-todo-detail" data-id="${todo.id}" title="クリックで詳細を表示"><span class="todo-id">#${todo.id}</span> ${escapeHtml(todo.title)}</button>
    ${time}${badges(todo)}${statusBadges(todo, isToday)}
    <button type="button" class="btn btn-ghost queue-remove" data-action="day-remove" data-id="${todo.id}" title="リストから外す(TODO は消えません)" ${busy}>✕</button>
  </div>`
}

function autoHtml(todos) {
  const { settings } = getState()
  const plan = autoRunPlan(todos)
  const enabled = settings?.autoRunEnabled ?? false
  const next = plan.candidate
    ? `次の候補: <button type="button" class="queue-title inline" data-action="open-todo-detail" data-id="${plan.candidate.id}">#${plan.candidate.id} ${escapeHtml(plan.candidate.title)}</button>`
    : ''
  return `<label class="settings-check"><input type="checkbox" data-action="auto-toggle" ${enabled ? 'checked' : ''} ${settings === null ? 'disabled' : ''}> 自動投入(上から順に、確認してから投入)</label>
    <span class="queue-next ${enabled ? '' : 'dim'}">${next}</span>`
}

function candidateHtml(todo) {
  return `<div class="day-pick-row">
    <button type="button" class="btn btn-ghost day-pick-add" data-action="day-pick" data-id="${todo.id}" title="リストに追加" ${view.busy ? 'disabled' : ''}>＋</button>
    <button type="button" class="queue-title" data-action="open-todo-detail" data-id="${todo.id}" title="クリックで詳細を表示"><span class="todo-id">#${todo.id}</span> ${escapeHtml(todo.title)}</button>
    ${badges(todo)}
  </div>`
}

function renderCandidates(ids) {
  const groups = candidateGroups(getState().todos, ids, view.previous, view.date, $('#daylist-search').value)
  const sections = [
    ['期限超過', groups.overdue],
    ['前回の未完了', groups.unfinished],
    ['その他の未完了', groups.others],
  ].filter(([, list]) => list.length > 0)
  $('#daylist-candidates').innerHTML = sections.length
    ? sections.map(([label, list]) => `<div class="day-pick-group">${label}(${list.length})</div>${list.map(candidateHtml).join('')}`).join('')
    : `<p class="queue-empty">追加できる未完了の TODO はありません。</p>`
}

export function renderDayList() {
  const rows = $('#daylist-rows')
  if (!rows || view.date === null) return
  const todos = listed()
  const isToday = view.date === todayIso()
  const open = todos.filter((t) => t.status !== 'done').length
  $('#daylist-title').textContent = isToday ? '今日やること' : 'この日のやること'
  $('#daylist-count').textContent = view.loaded ? `残り ${open}件${todos.length !== open ? ` / 完了 ${todos.length - open}` : ''}` : ''
  $('#daylist-auto').hidden = !isToday
  $('#daylist-auto').innerHTML = isToday ? autoHtml(todos) : ''
  rows.innerHTML = !view.loaded
    ? `<p class="queue-empty">読み込み中…</p>`
    : todos.length === 0
      ? `<p class="queue-empty">まだありません。下の欄にタイトルを入力するか、候補の「＋」で足してください。</p>`
      : todos.map((t, i) => rowHtml(t, i, todos.length, isToday)).join('')
  renderCandidates(todos.map((t) => t.id))
}

async function createFromInput() {
  const input = $('#daylist-new')
  const title = input.value.trim()
  if (!title || view.busy || !view.loaded) return
  await mutate(async (date) => {
    const data = await api.addToDayList(date, { title })
    input.value = ''
    await refreshTodos()
    return data
  })
  input.focus()
}

function reorder(id, delta) {
  const ids = listed().map((t) => t.id)
  void mutate((date) => api.reorderDayList(date, moveId(ids, id, delta)))
}

function complete(btn, id) {
  const run = () => withButtonBusy(btn, () => toggleTodoComplete(id))
  const todo = getState().todos.find((t) => t.id === id)
  if (!needsCompletionConfirm(todo)) run()
  else twoStepConfirm(btn, run, { armedText: null, restoreText: null, hint: 'もう一度クリックで完了します（Rexセッションも閉じます）' })
}

async function saveAutoRun(enabled) {
  try {
    const settings = await api.updateSettings({ autoRunEnabled: enabled })
    setState({ settings })
    toast(enabled ? '自動投入を有効にしました。投入のたびに確認します' : '自動投入を止めました')
  } catch (err) {
    toastError(err.message)
    renderDayList()
  }
}

function handleClick(ev) {
  const btn = ev.target.closest('[data-action]')
  if (!btn || btn.tagName === 'INPUT') return
  const action = btn.dataset.action
  const id = Number(btn.dataset.id)
  if (action === 'open-todo-detail') openTodoDetail(id)
  else if (action === 'day-up') reorder(id, -1)
  else if (action === 'day-down') reorder(id, 1)
  else if (action === 'day-remove') void mutate((date) => api.removeFromDayList(date, id))
  else if (action === 'day-pick') void mutate((date) => api.addToDayList(date, { todoId: id }))
  else if (action === 'day-complete') complete(btn, id)
  else if (action === 'day-create') void createFromInput()
  else if (action === 'day-start') void start(id)
  else if (action === 'day-open-session') void openSession(id)
  else if (action === 'day-grill') void withButtonBusy(btn, () => grillTodo(id))
  else if (action === 'day-grilled') void withButtonBusy(btn, () => finishGrill(id))
  else if (action === 'day-dispatch') {
    const todo = listed().find((t) => t.id === id)
    if (todo) openPromptDialog(todo)
  }
}

async function start(id) {
  try {
    await api.startTodo(id)
    await refreshTodos()
  } catch (err) {
    toastError(err.message)
  }
}

export function initDayList() {
  const section = $('#day-list')
  section.addEventListener('click', (ev) => {
    handleClick(ev)
    // ページ全体のクリック処理(day.js)と二重に詳細を開かないようにする。
    ev.stopPropagation()
  })
  section.addEventListener('change', (ev) => {
    if (ev.target.dataset?.action === 'auto-toggle') void saveAutoRun(ev.target.checked)
  })
  $('#daylist-search').addEventListener('input', () => renderCandidates(listed().map((t) => t.id)))
  $('#daylist-new').addEventListener('keydown', (ev) => {
    // 日本語入力の確定の Enter では追加しない。
    if (ev.key === 'Enter' && !ev.isComposing) {
      ev.preventDefault()
      void createFromInput()
    }
  })
}
