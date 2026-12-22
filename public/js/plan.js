// Plan page: 上段は進行中のマイルストーンの完了率・残り件数と未完了の TODO
// (日付をここで入れる。その日の「今日やること」に自動で入る)。下段は
// a week-scale timeline of milestones, ranged dynamically from
// their start/target dates (with a one-week margin on each side). TODOs that
// carry a due date are listed under their milestone as a marker on that day;
// due-dated TODOs with no milestone form a trailing 「マイルストーンなし」 group.

import { api } from './api.js'
import { refreshBoth } from './data.js'
import { planProgress } from './lib/planProgress.js'
import { computeRange, hasValidRange, posPct } from './lib/planRange.js'
import { dueTodos, groupDueTodosByMilestone } from './lib/planTodos.js'
import { compareTargetDate } from './lib/milestoneProgress.js'
import { comparePriority, priorityBadge } from './lib/priority.js'
import { getState } from './state.js'
import { openTodoDetail } from './todoDetailDialog.js'
import { $, escapeHtml, formatMonthDay, toast, toastError, todayIso } from './utils.js'

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

function weekTicks(start, end) {
  const ticks = []
  let cursor = new Date(start)
  while (cursor.getTime() <= end.getTime()) {
    const mm = String(cursor.getUTCMonth() + 1).padStart(2, '0')
    const dd = String(cursor.getUTCDate()).padStart(2, '0')
    ticks.push(`${mm}/${dd}`)
    cursor = new Date(cursor.getTime() + WEEK_MS)
  }
  return ticks
}

function statusIcon(todo) {
  if (todo.status === 'done') return '✔'
  if (todo.sessionState === 'working') return '▶'
  if (todo.sessionState === 'blocked') return '⏸'
  return '○'
}

function planRow(m, start, end, today) {
  const pct = m.status === 'done' ? 100 : m.linkedCount ? Math.round((m.doneCount / m.linkedCount) * 100) : 0
  const left = posPct(m.startDate, start, end)
  const width = Math.max(posPct(m.targetDate, start, end) - left, 3)
  const late = m.status !== 'done' && m.targetDate < today
  const metaSuffix = m.status === 'done' ? ' · 完了' : late ? ' · 期限超過' : ''
  const badge = priorityBadge(m)
  const prio = badge ? `<span class="prio-badge ${badge.className}" title="${badge.title}">${badge.label}</span>` : ''
  return `<div class="plan-row" data-action="goto-milestones">
    <div class="plan-label">
      <div class="pl-name"><span class="ms-dot" style="width:8px;height:8px;border-radius:3px;background:${escapeHtml(m.color)}"></span>${escapeHtml(m.title)}</div>
      <div class="pl-meta ${late ? 'late' : ''}">${formatMonthDay(m.startDate)} → ${formatMonthDay(m.targetDate)}${metaSuffix}${prio ? ` ${prio}` : ''}</div>
    </div>
    <div class="plan-track">
      <div class="plan-bar ${m.status === 'done' ? 'pb-done' : ''}" style="left:${left}%;width:${width}%">
        <i style="width:${pct}%;background:${escapeHtml(m.color)}"></i>
        ${width >= 12 ? `<span class="pb-pct">${pct}%</span>` : ''}
      </div>
    </div>
  </div>`
}

function todoRow(t, start, end, today, color) {
  const done = t.status === 'done'
  const late = !done && t.dueDate < today
  const left = posPct(t.dueDate, start, end)
  return `<div class="plan-row plan-todo-row ${done ? 'd' : ''}" data-action="open-todo-detail" data-id="${t.id}" title="クリックで詳細を表示">
    <div class="plan-label">
      <div class="pl-todo"><span class="st">${statusIcon(t)}</span><span class="todo-id">#${t.id}</span> ${escapeHtml(t.title)}</div>
      <div class="pl-meta ${late ? 'late' : ''}">期日 ${formatMonthDay(t.dueDate)}${late ? ' · 期限超過' : ''}</div>
    </div>
    <div class="plan-track">
      <span class="plan-due ${late ? 'late' : ''}" style="left:${left}%;${color ? `background:${escapeHtml(color)}` : ''}"></span>
    </div>
  </div>`
}

function todoRows(todos, start, end, today, color) {
  return todos.map((t) => todoRow(t, start, end, today, color)).join('')
}

function groupHead(title) {
  return `<div class="plan-row plan-group-row"><div class="plan-label"><div class="pl-name">${title}</div></div><div class="plan-track"></div></div>`
}

function invalidDatesNote(excludedCount) {
  if (excludedCount === 0) return ''
  return `<p class="plan-invalid-note">${excludedCount}件のマイルストーンは日付が不正なため表示できません。</p>`
}

function progressRow(t, today) {
  const late = t.dueDate && t.dueDate < today
  return `<div class="queue-row">
    <button type="button" class="queue-title" data-action="open-todo-detail" data-id="${t.id}" title="クリックで詳細を表示"><span class="todo-id">#${t.id}</span> ${escapeHtml(t.title)}</button>
    <label class="plan-date ${late ? 'late' : ''}">日付
      <input type="date" id="plan-date-${t.id}" data-id="${t.id}" value="${escapeHtml(t.dueDate ?? '')}">
    </label>
  </div>`
}

function progressGroup({ milestone, pct, remaining, todos }, today) {
  const title = milestone
    ? `<span class="ms-dot" style="width:8px;height:8px;border-radius:3px;background:${escapeHtml(milestone.color)}"></span>${escapeHtml(milestone.title)}`
    : 'マイルストーンなし'
  const meter = milestone
    ? `<span class="plan-pct">${pct}% 完了</span><span class="plan-meter"><i style="width:${pct}%;background:${escapeHtml(milestone.color)}"></i></span>`
    : ''
  return `<div class="plan-progress-group">
    <div class="plan-progress-head"><span class="plan-progress-title">${title}</span>${meter}<span class="plan-remaining">残り ${remaining}件</span></div>
    ${todos.length ? `<div class="queue-list">${todos.map((t) => progressRow(t, today)).join('')}</div>` : ''}
  </div>`
}

function renderProgress() {
  const host = $('#plan-progress')
  // 日付を入力している最中は描き直さない(入力欄が作り直されて途切れる)。
  if (host.contains(document.activeElement) && document.activeElement.type === 'date') return
  const { milestones, todos } = getState()
  const today = todayIso()
  const groups = planProgress(milestones, todos)
  host.innerHTML = groups.length
    ? groups.map((g) => progressGroup(g, today)).join('')
    : `<p class="plan-empty">進行中のマイルストーンも未完了の TODO もありません。</p>`
}

async function saveDate(input) {
  // 年を打っている途中の値(0002 年など)は保存しない。
  if (input.value && input.value < '2000-01-01') return
  const id = Number(input.dataset.id)
  try {
    await api.updateTodo(id, { dueDate: input.value || null })
    toast(input.value ? `#${id} の日付を ${formatMonthDay(input.value)} にしました` : `#${id} の日付を外しました`)
    input.blur()
    await refreshBoth()
  } catch (err) {
    toastError(err.message)
  }
}

export function renderPlan() {
  renderProgress()
  const allMilestones = getState().milestones
  // 見送りは期限を外しているので、計画の線表には出さない(除外の注記にも数えない)。
  const plannable = allMilestones.filter((m) => m.status !== 'skipped')
  const milestones = plannable.filter(hasValidRange)
  const excludedCount = plannable.length - milestones.length
  const today = todayIso()
  const todos = dueTodos(getState().todos)
  const { start, end } = computeRange(milestones, today, todos.map((t) => t.dueDate))

  $('#plan-range').textContent = `${start.toISOString().slice(0, 10)} 〜 ${end.toISOString().slice(0, 10)}`
  $('#plan-weeks').innerHTML = weekTicks(start, end)
    .map((w) => `<span>${w}</span>`)
    .join('')
  $('#plan-invalid-note').innerHTML = invalidDatesNote(excludedCount)

  if (milestones.length === 0 && todos.length === 0) {
    // Only claim "nothing planned yet" when that's actually true — if every
    // milestone was excluded for bad dates, the note above already explains
    // why the timeline is empty (F34).
    $('#plan-body').innerHTML =
      excludedCount === 0 ? `<p class="plan-empty">マイルストーンや期日付きTODOがまだありません。</p>` : ''
    $('#plan-legend').innerHTML = ''
    return
  }

  // 未完了が先、その中は優先順位(緊急度+重要度、同点は緊急度)の高い順、
  // 同じなら期限の近い順。完了は末尾に期限順。
  const rows = [...milestones].sort(
    (a, b) =>
      Number(a.status === 'done') - Number(b.status === 'done') ||
      (a.status !== 'done' ? comparePriority(a, b) : 0) ||
      compareTargetDate(a, b)
  )
  // TODOs whose milestone was excluded for bad dates have no row to sit
  // under, so they fall into the trailing group rather than disappearing.
  const groups = groupDueTodosByMilestone(todos, milestones)
  const unassigned = groups.get(null) ?? []
  const todayPct = posPct(today, start, end)
  $('#plan-body').innerHTML =
    rows.map((m) => planRow(m, start, end, today) + todoRows(groups.get(m.id) ?? [], start, end, today, m.color)).join('') +
    (unassigned.length ? groupHead('マイルストーンなし') + todoRows(unassigned, start, end, today, null) : '') +
    `<div class="plan-today" style="left: calc(200px + (100% - 200px) * ${todayPct / 100})"></div>`

  $('#plan-legend').innerHTML = `
    <span><i style="background:var(--ms-a)"></i> 進捗(完了TODO率)</span>
    <span><i style="background:var(--bg-hover);border:1px solid var(--border)"></i> 計画期間</span>
    <span><i class="pl-due-sample"></i> TODOの期日</span>
    <span><i class="pl-today"></i> 今日 (${formatMonthDay(today)})</span>
    <span style="color:var(--blocked)">期限超過は赤表示</span>`
}

export function initPlan() {
  $('#plan-progress').addEventListener('click', (ev) => {
    const todo = ev.target.closest('[data-action="open-todo-detail"]')
    if (todo) openTodoDetail(Number(todo.dataset.id))
  })
  $('#plan-progress').addEventListener('change', (ev) => {
    if (ev.target.type === 'date') void saveDate(ev.target)
  })
  $('#plan-body').addEventListener('click', (ev) => {
    const todo = ev.target.closest('[data-action="open-todo-detail"]')
    if (todo) {
      openTodoDetail(Number(todo.dataset.id))
      return
    }
    if (ev.target.closest('[data-action="goto-milestones"]')) {
      document.querySelector('[data-page="milestones"]').click()
    }
  })
}
