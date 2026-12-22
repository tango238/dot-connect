import { describe, expect, test } from 'bun:test'
import { runningCount, runningTodos } from '../../public/js/lib/runningTodos.js'

describe('runningTodos', () => {
  const todos = [
    { id: 5, sessionState: 'idle', status: 'open' },
    { id: 2, sessionState: 'done', status: 'open' },
    { id: 9, sessionState: 'working', status: 'open' },
    { id: 1, sessionState: 'blocked', status: 'open' },
    { id: 3, sessionState: 'working', status: 'open' },
    { id: 4, sessionState: 'working', status: 'done' },
    { id: 6, sessionState: null, status: 'open' },
  ]

  test('セッション付きの未完了TODOを 実行中→承認待ち→待機→完了・未確認、id 順で返す', () => {
    expect(runningTodos(todos).map((t) => t.id)).toEqual([3, 9, 1, 5, 2])
  })

  test('件数は一覧と一致する', () => {
    expect(runningCount(todos)).toBe(5)
  })
})
