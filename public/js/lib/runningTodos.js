// Pure helpers for the todos that currently hold a rex session — shared by the
// sidebar's running list and the "管理中" count.

/**
 * Counts todos linked to a rex session and not done.
 *
 * @param {{ sessionState: string|null, status: 'open'|'done' }[]} todos
 */
export function runningCount(todos) {
  return todos.filter((t) => t.sessionState !== null && t.status !== 'done').length
}

const SESSION_RANK = { working: 0, blocked: 1, idle: 2, done: 3 }

/**
 * The running todos (same filter as runningCount), ordered so the ones needing
 * attention come first: working → blocked → idle → done, then by id. Rendered
 * in the sidebar, each linking to its detail.
 *
 * @param {{ id: number, sessionState: string|null, status: 'open'|'done' }[]} todos
 */
export function runningTodos(todos) {
  return todos
    .filter((t) => t.sessionState !== null && t.status !== 'done')
    .sort((a, b) => (SESSION_RANK[a.sessionState] ?? 9) - (SESSION_RANK[b.sessionState] ?? 9) || a.id - b.id)
}
