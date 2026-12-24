import { describe, expect, test } from 'bun:test'
import { canOpenSession, DETAIL_GROUPS, detailRows, formatDateTime, parseSqliteUtc, SESSION_LABEL } from '../../public/js/lib/todoDetail.js'

function todo(overrides) {
  return {
    id: 1,
    title: 'T',
    description: '',
    milestoneId: null,
    status: 'open',
    urgency: 1, importance: 1,
    dueDate: null,
    model: null,
    workspacePath: null,
    herdrPaneId: null,
    sessionState: null,
    dispatchedAt: null,
    completedAt: null,
    createdAt: '2026-07-31 01:44:05',
    ...overrides,
  }
}

function labels(rows) {
  return rows.map((r) => r.label)
}

function valueOf(rows, label) {
  return rows.find((r) => r.label === label)?.value
}

describe('SESSION_LABEL', () => {
  test('covers every SessionState the API can return', () => {
    expect(SESSION_LABEL).toEqual({
      working: '実行中',
      done: '完了・未確認',
      blocked: '承認待ち',
      idle: '待機',
    })
  })
})

describe('parseSqliteUtc', () => {
  test('reads SQLite datetime() output as UTC, not local time', () => {
    expect(parseSqliteUtc('2026-07-31 01:44:05').toISOString()).toBe('2026-07-31T01:44:05.000Z')
  })

  test('also accepts a full ISO8601 string', () => {
    expect(parseSqliteUtc('2026-07-31T01:44:05Z').toISOString()).toBe('2026-07-31T01:44:05.000Z')
  })

  test('returns null for null, empty, and unparseable input', () => {
    expect(parseSqliteUtc(null)).toBe(null)
    expect(parseSqliteUtc('')).toBe(null)
    expect(parseSqliteUtc('not-a-date')).toBe(null)
  })
})

describe('formatDateTime', () => {
  test('converts UTC to the given timezone', () => {
    expect(formatDateTime('2026-07-31 01:44:05', 'Asia/Tokyo')).toBe('2026-07-31 10:44')
  })

  test('crosses the date boundary correctly', () => {
    expect(formatDateTime('2026-07-30 16:30:00', 'Asia/Tokyo')).toBe('2026-07-31 01:30')
  })

  test('leaves the value alone when the timezone is UTC', () => {
    expect(formatDateTime('2026-07-31 01:44:05', 'UTC')).toBe('2026-07-31 01:44')
  })

  test('drops seconds', () => {
    expect(formatDateTime('2026-07-31 01:44:59', 'UTC')).toBe('2026-07-31 01:44')
  })

  test('returns null for missing values', () => {
    expect(formatDateTime(null, 'UTC')).toBe(null)
    expect(formatDateTime('', 'UTC')).toBe(null)
  })
})

describe('detailRows', () => {
  test('a bare open todo shows only status and created', () => {
    expect(labels(detailRows(todo(), 'UTC'))).toEqual(['ステータス', '作成'])
  })

  test('a fully populated todo shows every row in a fixed order', () => {
    const rows = detailRows(
      todo({
        status: 'done',
        urgency: 5,
        dueDate: '2026-09-30',
        scheduledStart: '2026-09-28T10:00',
        scheduledEnd: '2026-09-28T11:30',
        model: 'opus',
        sessionState: 'working',
        herdrPaneId: 'w1:p1',
        workspacePath: '/Users/you/projects/my-app',
        dispatchedAt: '2026-07-31 02:00:00',
        completedAt: '2026-07-31 03:00:00',
      }),
      'UTC',
      '2026-08-07'
    )
    expect(labels(rows)).toEqual([
      'ステータス',
      'セッション',
      '優先度',
      '期限',
      '予定',
      '作業ディレクトリ',
      'モデル',
      '作成',
      '投入',
      '完了',
    ])
    // 編集フォームのセクションと同じ見出しでまとまる(順番もその通り)。
    expect(rows.map((r) => r.group)).toEqual([
      '状態',
      '状態',
      '優先度・日程',
      '優先度・日程',
      '優先度・日程',
      'Rex 投入',
      'Rex 投入',
      '履歴',
      '履歴',
      '履歴',
    ])
    expect(rows.every((r) => DETAIL_GROUPS.includes(r.group))).toBe(true)
  })

  test('Grill rows sit with the status rows', () => {
    const rows = detailRows(todo({ grilledAt: '2026-07-31 01:50:00' }), 'UTC')
    expect(rows.find((r) => r.label === 'Grill')?.group).toBe('状態')
  })

  test('status reads 未着手 when open and 完了 when done', () => {
    expect(valueOf(detailRows(todo({ status: 'open' }), 'UTC'), 'ステータス')).toBe('未着手')
    expect(valueOf(detailRows(todo({ status: 'done' }), 'UTC'), 'ステータス')).toBe('完了')
  })

  test('priority shows both levels', () => {
    expect(valueOf(detailRows(todo({ urgency: 5 }), 'UTC'), '優先度')).toBe('緊急度 5 / 重要度 1')
    expect(valueOf(detailRows(todo({ urgency: 3, importance: 4 }), 'UTC'), '優先度')).toBe('緊急度 3 / 重要度 4')
  })

  test('期限があれば「期限」行を出す', () => {
    const rows = detailRows(todo({ dueDate: '2026-09-30' }), 'UTC', '2026-08-07')
    expect(valueOf(rows, '期限')).toContain('9/30')
  })

  test('期限は行バッジと同じ相対表現を使う', () => {
    expect(valueOf(detailRows(todo({ dueDate: '2026-08-07' }), 'UTC', '2026-08-07'), '期限')).toBe('今日')
    expect(valueOf(detailRows(todo({ dueDate: '2026-08-05' }), 'UTC', '2026-08-07'), '期限')).toBe(
      '8/5 (2日超過)'
    )
  })

  test('予定があれば「予定」行を日付と時間帯で出し、無ければ出さない', () => {
    const rows = detailRows(
      todo({ scheduledStart: '2026-09-28T10:00', scheduledEnd: '2026-09-28T11:30' }),
      'UTC',
      '2026-08-07'
    )
    expect(valueOf(rows, '予定')).toBe('9/28 10:00–11:30')
    expect(rows.find((r) => r.label === '予定')?.mono).toBe(true)
    expect(labels(detailRows(todo({ scheduledStart: null, scheduledEnd: null }), 'UTC'))).not.toContain('予定')
    // 片方だけ(フィールド追加前の行や壊れた値)は予定として扱わない
    expect(labels(detailRows(todo({ scheduledStart: '2026-09-28T10:00' }), 'UTC'))).not.toContain('予定')
  })

  test('期限が無ければ行を出さない', () => {
    expect(labels(detailRows(todo({ dueDate: null }), 'UTC', '2026-08-07'))).not.toContain('期限')
    expect(labels(detailRows(todo({ dueDate: undefined }), 'UTC', '2026-08-07'))).not.toContain('期限')
  })

  test('there is no priority row when both levels are 1, or for a todo predating the fields', () => {
    expect(labels(detailRows(todo({ urgency: 1, importance: 1 }), 'UTC'))).not.toContain('優先度')
    expect(labels(detailRows(todo({ urgency: undefined, importance: undefined }), 'UTC'))).not.toContain('優先度')
  })

  test('model is flagged mono and dropped when the todo uses the default', () => {
    const rows = detailRows(todo({ model: 'claude-opus-5' }), 'UTC')
    expect(rows.find((r) => r.label === 'モデル')).toEqual({
      group: 'Rex 投入',
      label: 'モデル',
      value: 'claude-opus-5',
      mono: true,
    })
    expect(labels(detailRows(todo({ model: null }), 'UTC'))).not.toContain('モデル')
    expect(labels(detailRows(todo({ model: undefined }), 'UTC'))).not.toContain('モデル')
  })

  test('session appends the pane id when rex has one', () => {
    const rows = detailRows(todo({ sessionState: 'working', herdrPaneId: 'w1:p1' }), 'UTC')
    expect(valueOf(rows, 'セッション')).toBe('実行中 (w1:p1)')
  })

  test('session omits the pane suffix when there is no pane id', () => {
    const rows = detailRows(todo({ sessionState: 'blocked', herdrPaneId: null }), 'UTC')
    expect(valueOf(rows, 'セッション')).toBe('承認待ち')
  })

  test('an unknown sessionState falls back to the raw value', () => {
    const rows = detailRows(todo({ sessionState: 'mystery' }), 'UTC')
    expect(valueOf(rows, 'セッション')).toBe('mystery')
  })

  test('there is no session row when the todo has no session', () => {
    expect(labels(detailRows(todo({ sessionState: null }), 'UTC'))).not.toContain('セッション')
  })

  test('workspacePath is flagged mono and dropped when blank', () => {
    const rows = detailRows(todo({ workspacePath: '/tmp/proj' }), 'UTC')
    expect(rows.find((r) => r.label === '作業ディレクトリ')).toEqual({
      group: 'Rex 投入',
      label: '作業ディレクトリ',
      value: '/tmp/proj',
      mono: true,
    })
    expect(labels(detailRows(todo({ workspacePath: '' }), 'UTC'))).not.toContain('作業ディレクトリ')
    expect(labels(detailRows(todo({ workspacePath: null }), 'UTC'))).not.toContain('作業ディレクトリ')
  })

  test('additional workspace paths show as one mono row, one per line, and no row when empty', () => {
    const rows = detailRows(todo({ workspacePath: '/p', additionalWorkspacePaths: ['/a', '/b'] }), 'UTC')
    expect(rows.find((r) => r.label === '追加の作業ディレクトリ')).toEqual({
      group: 'Rex 投入',
      label: '追加の作業ディレクトリ',
      value: '/a\n/b',
      mono: true,
    })
    expect(labels(detailRows(todo({ workspacePath: '/p', additionalWorkspacePaths: [] }), 'UTC'))).not.toContain('追加の作業ディレクトリ')
  })

  test('timestamps are formatted in the given timezone', () => {
    const rows = detailRows(todo({ createdAt: '2026-07-31 01:44:05' }), 'Asia/Tokyo')
    expect(valueOf(rows, '作成')).toBe('2026-07-31 10:44')
  })

  test('null timestamps drop their row entirely', () => {
    const rows = detailRows(todo({ dispatchedAt: null, completedAt: null }), 'UTC')
    expect(labels(rows)).not.toContain('投入')
    expect(labels(rows)).not.toContain('完了')
  })

  test('returns a fresh array and never mutates the todo', () => {
    const input = todo({ workspacePath: '/tmp/proj' })
    const snapshot = { ...input }
    detailRows(input, 'UTC')
    expect(input).toEqual(snapshot)
  })
})

describe('detailRows status row', () => {
  test('open な PR があると「レビュー待ち」', () => {
    const rows = detailRows(
      todo({ status: 'open', sessionState: null, pullRequests: [{ state: 'open', isDraft: false }] }),
      'UTC',
      '2026-08-07'
    )
    expect(rows.find((r) => r.label === 'ステータス').value).toBe('レビュー待ち')
  })

  test('セッションだけなら「確認待ち」', () => {
    const rows = detailRows(
      todo({ status: 'open', sessionState: 'idle', pullRequests: [] }),
      'UTC',
      '2026-08-07'
    )
    expect(rows.find((r) => r.label === 'ステータス').value).toBe('確認待ち')
  })

  test('完了は「完了」', () => {
    const rows = detailRows(
      todo({ status: 'done', sessionState: null, pullRequests: [] }),
      'UTC',
      '2026-08-07'
    )
    expect(rows.find((r) => r.label === 'ステータス').value).toBe('完了')
  })

  test('何もなければ「未着手」', () => {
    const rows = detailRows(
      todo({ status: 'open', sessionState: null, pullRequests: [] }),
      'UTC',
      '2026-08-07'
    )
    expect(rows.find((r) => r.label === 'ステータス').value).toBe('未着手')
  })
})

describe('canOpenSession', () => {
  test.each(['working', 'blocked', 'idle', 'done'])('未完了でセッションが %s なら開ける', (sessionState) => {
    expect(canOpenSession(todo({ sessionState }))).toBe(true)
  })

  test('Grill 中でも開ける', () => {
    expect(canOpenSession(todo({ sessionState: 'working', grillDir: '/tmp/grill' }))).toBe(true)
  })

  test('セッションが無ければ開けない', () => {
    expect(canOpenSession(todo({ sessionState: null }))).toBe(false)
  })

  test('完了済みはセッションの紐づけが残っていても開けない', () => {
    expect(canOpenSession(todo({ status: 'done', sessionState: 'idle', herdrPaneId: 'block:1' }))).toBe(false)
  })
})
