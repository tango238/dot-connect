// 計画ページ上段: マイルストーンごとの進み具合と、残っている TODO。
// DOM は触らない。

import { completionPct, compareTargetDate } from './milestoneProgress.js'
import { comparePriority } from './priority.js'

// 日付あり(早い順)→ 日付なし(優先順)。
function byDue(a, b) {
  const x = a.dueDate ?? '9999-99-99'
  const y = b.dueDate ?? '9999-99-99'
  if (x !== y) return x < y ? -1 : 1
  return comparePriority(a, b) || a.id - b.id
}

/**
 * 進行中のマイルストーンを優先順で。末尾に、マイルストーンの無い(または進行中
 * でないものに付いた)未完了 TODO を milestone: null でまとめる。
 * @returns {{ milestone: object|null, pct: number|null, remaining: number, todos: object[] }[]}
 */
export function planProgress(milestones, todos) {
  const active = milestones
    .filter((m) => m.status === 'active')
    .sort((a, b) => comparePriority(a, b) || compareTargetDate(a, b))
  const open = todos.filter((t) => t.status !== 'done')
  const groups = active.map((milestone) => {
    const list = open.filter((t) => t.milestoneId === milestone.id).sort(byDue)
    return { milestone, pct: completionPct(milestone), remaining: list.length, todos: list }
  })
  const ids = new Set(active.map((m) => m.id))
  const rest = open.filter((t) => !ids.has(t.milestoneId)).sort(byDue)
  if (rest.length) groups.push({ milestone: null, pct: null, remaining: rest.length, todos: rest })
  return groups
}
