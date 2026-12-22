// 記録ページ: 1週間分の完了の記録と統計(← → で今週まで移動できる)。数値は
// 毎回サーバーが DB から集計するので、常に最新。

import { api } from './api.js'
import { addDaysToDateStr, mondayOf } from './lib/week.js'
import { canGoNext } from './lib/reportNav.js'
import {
  barHeights,
  completionRatio,
  deltaLabel,
  formatLeadTime,
  netFlowLabel,
  ratioPercent,
  sharePercent,
  weekdayLabel,
} from './lib/reportStats.js'
import { formatDateTime } from './lib/todoDetail.js'
import { getState, setState } from './state.js'
import { openTodoDetail } from './todoDetailDialog.js'
import { $, escapeHtml, formatMonthDay, toast, toastError, todayIso } from './utils.js'


export function currentWeekStart() {
  // todayIso() reads local wall-clock date; new Date().toISOString() would
  // read UTC and land a day early during JST 00:00-09:00 (F28).
  return mondayOf(todayIso())
}

// "2026-07-21 09:00" (local) → "7/21 09:00"
function shortDateTime(sqliteUtc) {
  const formatted = formatDateTime(sqliteUtc)
  if (!formatted) return ''
  const [date, time] = formatted.split(' ')
  return `${formatMonthDay(date)} ${time}`
}

function deltaHtml(current, previous) {
  const delta = deltaLabel(current, previous)
  const cls = delta.dir === 'up' ? 'up' : delta.dir === 'down' ? 'warn' : ''
  return `<div class="rep-delta ${cls}">${escapeHtml(delta.text)}</div>`
}

function statCard(num, label, extra = '') {
  return `<div class="rep-card"><div class="rep-num">${num}</div><div class="rep-label">${label}</div>${extra}</div>`
}

function heroSection(stats) {
  const pct = completionRatio(stats.completedCount, stats.createdCount)
  return `<div class="rep-hero">
    <div class="rep-donut" style="--pct:${pct}" role="img" aria-label="登録 ${stats.createdCount} 件に対して完了 ${stats.completedCount} 件">
      <div class="rep-donut-in">
        <div class="rep-donut-num">${stats.completedCount}</div>
        <div class="rep-donut-sub">完了 / 登録 ${stats.createdCount}</div>
      </div>
    </div>
    <div class="rep-hero-text">
      <div class="rep-hero-title">完了と登録のバランス</div>
      <p>${escapeHtml(netFlowLabel(stats.createdCount, stats.completedCount))}</p>
      ${deltaHtml(stats.completedCount, stats.previous.completedCount)}
    </div>
  </div>`
}

function cardsSection(stats) {
  const onTimePct = ratioPercent(stats.onTime.onTimeCount, stats.onTime.withDueCount)
  const linkedPct = ratioPercent(stats.milestoneLinkedCount, stats.completedCount)
  return `<div class="rep-cards">
    ${statCard(stats.completedCount, '完了したTODO', deltaHtml(stats.completedCount, stats.previous.completedCount))}
    ${statCard(stats.createdCount, '登録したTODO', deltaHtml(stats.createdCount, stats.previous.createdCount))}
    ${statCard(`${stats.dispatchCount}<small> 回</small>`, 'Rexセッション投入', deltaHtml(stats.dispatchCount, stats.previous.dispatchCount))}
    ${statCard(
      onTimePct === null ? '–' : `${onTimePct}<small> %</small>`,
      '期日内に完了',
      `<div class="rep-delta">${stats.onTime.onTimeCount} / ${stats.onTime.withDueCount} 件(期日あり)</div>`
    )}
    ${statCard(
      `${stats.milestoneLinkedCount}<small> / ${stats.completedCount}</small>`,
      'うちマイルストーン関連',
      `<div class="rep-delta ${linkedPct !== null && linkedPct < 70 ? 'warn' : 'up'}">${linkedPct === null ? '完了なし' : `関連率 ${linkedPct}%`}</div>`
    )}
    ${statCard(formatLeadTime(stats.leadTime.medianMinutes), '登録→完了の中央値', `<div class="rep-delta">平均 ${escapeHtml(formatLeadTime(stats.leadTime.averageMinutes))}</div>`)}
  </div>`
}

function barsSection(stats, today) {
  const cols = barHeights(stats.daily)
    .map(
      (d) => `<div class="rep-bar-col ${d.date === today ? 'today' : ''}" title="${escapeHtml(d.date)}: 登録 ${d.created} / 完了 ${d.completed}">
        <div class="rep-bar-pair">
          <div class="rep-bar created" style="height:${d.createdPct}%"></div>
          <div class="rep-bar completed" style="height:${d.completedPct}%"></div>
        </div>
        <div class="rep-bar-label">${weekdayLabel(d.date)}<br>${escapeHtml(formatMonthDay(d.date))}</div>
      </div>`
    )
    .join('')
  return `<div class="rep-sec">
    <h2>日別の登録・完了</h2>
    <div class="rep-bars">${cols}</div>
    <div class="rep-legend"><span><i class="created"></i>登録</span><span><i class="completed"></i>完了</span></div>
  </div>`
}

function completedSection(stats) {
  const items = stats.completed
    .map(
      (todo) => `<li>
        <span class="rk">✔</span>
        <div class="rt">
          <button type="button" data-action="open-todo" data-id="${todo.id}">${escapeHtml(todo.title)}</button>
          <div class="rm">#${todo.id}${todo.milestoneTitle ? ` · ${escapeHtml(todo.milestoneTitle)}` : ''}</div>
        </div>
        <span class="rl">${escapeHtml(shortDateTime(todo.completedAt))}</span>
      </li>`
    )
    .join('')
  const body = items ? `<ol class="rep-rank">${items}</ol>` : '<p>この週に完了したTODOはありません。</p>'
  return `<div class="rep-sec"><h2>完了の記録 <span class="rep-sub-tag">${stats.completed.length}件</span></h2>${body}</div>`
}

function fastestSection(stats) {
  if (stats.fastest.length === 0) {
    return `<div class="rep-sec"><h2>登録から完了が速かったTODO</h2><p>この週に完了したTODOはありません。</p></div>`
  }
  const items = stats.fastest
    .map(
      (todo, i) => `<li>
        <span class="rk">${i + 1}</span>
        <div class="rt">
          <button type="button" data-action="open-todo" data-id="${todo.id}">${escapeHtml(todo.title)}</button>
          <div class="rm">${escapeHtml(shortDateTime(todo.createdAt))} → ${escapeHtml(shortDateTime(todo.completedAt))}${
            todo.milestoneTitle ? ` · ${escapeHtml(todo.milestoneTitle)}` : ''
          }</div>
        </div>
        <span class="rl">${escapeHtml(formatLeadTime(todo.leadMinutes))}</span>
      </li>`
    )
    .join('')
  return `<div class="rep-sec"><h2>登録から完了が速かったTODO <span class="rep-sub-tag">ベスト${stats.fastest.length}</span></h2><ol class="rep-rank">${items}</ol></div>`
}

function hbar(label, count, counts, color = null) {
  const fill = `width:${sharePercent(count, counts)}%${color ? `;--bar-color:${escapeHtml(color)}` : ''}`
  return `<div class="rep-hbar"><span class="hl" title="${escapeHtml(label)}">${escapeHtml(label)}</span><span class="ht"><span class="hf" style="${fill}"></span></span><span class="hn">${count}</span></div>`
}

function breakdownSection(stats) {
  const levels = [5, 4, 3, 2, 1]
  const levelBars = (label, counts) => {
    const values = levels.map((l) => counts?.[l] ?? 0)
    return levels.map((l, i) => hbar(`${label} ${l}`, values[i], values)).join('')
  }
  const urgency = levelBars('緊急度', stats.byUrgency)
  const importance = levelBars('重要度', stats.byImportance)
  const msCounts = stats.byMilestone.map((m) => m.count)
  const milestones = stats.byMilestone.length
    ? stats.byMilestone.map((m) => hbar(m.title, m.count, msCounts, m.color)).join('')
    : `<p>この週に完了したTODOはありません。</p>`
  return `<div class="rep-sec">
    <h2>内訳</h2>
    <div class="rep-sub-h">完了の緊急度</div>
    ${urgency}
    <div class="rep-sub-h">完了の重要度</div>
    ${importance}
    <div class="rep-sub-h">完了の多いマイルストーン</div>
    ${milestones}
    <div class="rep-sub-h">未完了の状況(現在)</div>
    <div class="rep-kv"><span>未完了のTODO</span><b>${stats.backlog.openCount}</b></div>
    <div class="rep-kv"><span>期限切れ</span><b class="${stats.backlog.overdueCount > 0 ? 'warn' : ''}">${stats.backlog.overdueCount}</b></div>
    <div class="rep-kv"><span>この週が期日</span><b>${stats.backlog.dueThisWeekCount}</b></div>
  </div>`
}

function statsSection(stats, status, today) {
  if (status === 'error' && !stats) {
    return `<div class="rep-empty"><p>統計の取得に失敗しました。</p><button class="btn btn-accent" id="retry-report-btn">再試行</button></div>`
  }
  if (!stats) {
    return `<p class="page-sub">集計中…</p>`
  }
  return `<div class="rep-dash">${heroSection(stats)}${cardsSection(stats)}</div>
    ${completedSection(stats)}
    ${barsSection(stats, today)}
    <div class="rep-grid2">${fastestSection(stats)}${breakdownSection(stats)}</div>`
}

function weekNav(weekStart, latestWeekStart) {
  if (!weekStart) return ''
  return `<div class="rep-week-nav">
    <button class="btn btn-ghost" id="prev-week-btn" aria-label="前週">←</button>
    <span class="rep-week">${escapeHtml(weekStart)} 〜 ${escapeHtml(addDaysToDateStr(weekStart, 6))}</span>
    <button class="btn btn-ghost" id="next-week-btn" aria-label="次週" ${canGoNext(weekStart, latestWeekStart) ? '' : 'disabled'}>→</button>
    <button class="btn btn-ghost" id="this-week-btn" ${weekStart === latestWeekStart ? 'disabled' : ''}>今週</button>
  </div>`
}

function reportHeader(weekStart, latestWeekStart) {
  const badge = weekStart === latestWeekStart ? `<span class="rep-badge">今週</span>` : ''
  return `<div class="page-head rep-head">${badge}${weekNav(weekStart, latestWeekStart)}</div>`
}

export function renderReport() {
  const { reportWeekStart, reportLatestWeekStart, reportStats, reportStatsStatus } = getState()
  const container = $('#report-content')

  if (!reportWeekStart) {
    container.innerHTML = `<p class="page-sub">読み込み中…</p>`
    return
  }
  container.innerHTML =
    reportHeader(reportWeekStart, reportLatestWeekStart) +
    statsSection(reportStats, reportStatsStatus, todayIso())
}

async function loadStats(weekStart) {
  try {
    const stats = await api.getReportStats(weekStart)
    // The user may have moved to another week while this was in flight.
    if (getState().reportWeekStart !== weekStart) return
    setState({ reportStats: stats, reportStatsStatus: 'ready' })
  } catch (err) {
    if (getState().reportWeekStart !== weekStart) return
    toastError(err.message)
    setState({ reportStatsStatus: 'error' })
  }
}

async function loadWeek(weekStart) {
  setState({
    reportWeekStart: weekStart,
    reportStats: null,
    reportStatsStatus: 'loading',
    reportLatestWeekStart: currentWeekStart(),
  })
  await loadStats(weekStart)
}

/** Re-fetches the displayed week's statistics without any loading state —
 * used after TODO changes so the numbers follow along. */
export async function refreshReportStats() {
  const { reportWeekStart, reportStatsStatus } = getState()
  if (!reportWeekStart || reportStatsStatus === 'loading') return
  try {
    const stats = await api.getReportStats(reportWeekStart)
    const state = getState()
    if (state.reportWeekStart !== reportWeekStart) return
    if (JSON.stringify(state.reportStats) !== JSON.stringify(stats)) {
      setState({ reportStats: stats, reportStatsStatus: 'ready' })
    }
  } catch {
    // Keep showing the last good numbers; the next change will try again.
  }
}

let statsRefreshTimer = null

/** Debounced refreshReportStats, for the server's change events (which
 * arrive in bursts) — only bothers when the report page is on screen. */
export function scheduleReportStatsRefresh() {
  if (!$('#page-report').classList.contains('active')) return
  if (statsRefreshTimer !== null) clearTimeout(statsRefreshTimer)
  statsRefreshTimer = setTimeout(() => {
    statsRefreshTimer = null
    void refreshReportStats()
  }, 1500)
}

/** First visit loads the current week; later visits just refresh its numbers. */
export async function ensureReportLoaded() {
  if (getState().reportWeekStart) {
    await refreshReportStats()
    return
  }
  await loadWeek(currentWeekStart())
}

function prevWeek() {
  const { reportWeekStart } = getState()
  if (!reportWeekStart) return
  void loadWeek(addDaysToDateStr(reportWeekStart, -7))
}

function nextWeek() {
  const { reportWeekStart, reportLatestWeekStart } = getState()
  if (!canGoNext(reportWeekStart, reportLatestWeekStart)) return
  void loadWeek(addDaysToDateStr(reportWeekStart, 7))
}

export function initReport() {
  $('#report-content').addEventListener('click', (ev) => {
    const target = ev.target.closest('button')
    if (!target) return
    if (target.id === 'retry-report-btn') void loadWeek(getState().reportWeekStart)
    else if (target.id === 'prev-week-btn') prevWeek()
    else if (target.id === 'next-week-btn') nextWeek()
    else if (target.id === 'this-week-btn') void loadWeek(currentWeekStart())
    else if (target.dataset.action === 'open-todo') openTodoDetail(Number(target.dataset.id))
  })
}
