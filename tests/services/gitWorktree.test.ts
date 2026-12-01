// 実際の git を一時ディレクトリで動かす(ネットワークは使わない: origin は
// ローカルの bare リポジトリ)。herdr はフェイク。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDatabase } from '../../src/db/database'
import * as todoRepo from '../../src/db/todoRepo'
import { spawnExec } from '../../src/herdr/exec'
import type { HerdrClient } from '../../src/herdr/herdrClient'
import { dispatchTodo } from '../../src/services/dispatchService'
import { prepareDispatchWorktree } from '../../src/services/gitWorktree'

let tmp: string
let origin: string
let repo: string
let root: string

async function git(dir: string, ...args: string[]): Promise<string> {
  const result = await spawnExec(
    ['git', '-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args]
  )
  if (result.exitCode !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}

async function commitFile(dir: string, file: string): Promise<string> {
  writeFileSync(join(dir, file), file)
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', file)
  return git(dir, 'rev-parse', 'HEAD')
}

beforeEach(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'dc-worktree-')))
  origin = join(tmp, 'origin.git')
  repo = join(tmp, 'repo')
  root = join(tmp, 'worktrees')
  await git(tmp, 'init', '-q', '--bare', '-b', 'staging', origin)
  await git(tmp, 'init', '-q', '-b', 'staging', repo)
  await git(repo, 'remote', 'add', 'origin', origin)
  mkdirSync(join(repo, 'sub'))
  await commitFile(repo, join('sub', 'a.txt'))
  await git(repo, 'push', '-q', 'origin', 'staging')
})

afterEach(() => rmSync(tmp, { recursive: true, force: true }))

const prepare = (dir: string, todoId = 7) => prepareDispatchWorktree({ exec: spawnExec, root }, dir, todoId)

// 別の clone から origin を進める。repo はまだそれを知らない。
async function advanceOrigin(): Promise<string> {
  const other = join(tmp, 'other')
  await git(tmp, 'clone', '-q', origin, other)
  const head = await commitFile(other, 'newer.txt')
  await git(other, 'push', '-q', 'origin', 'staging')
  return head
}

describe('prepareDispatchWorktree', () => {
  test('returns null outside a git repository', async () => {
    const plain = join(tmp, 'plain')
    mkdirSync(plain)
    expect(await prepare(plain)).toBeNull()
  })

  test('branches from the latest origin default branch, not the local checkout', async () => {
    const latest = await advanceOrigin()
    await git(repo, 'checkout', '-qb', 'feature')
    await commitFile(repo, 'local-only.txt')
    writeFileSync(join(repo, 'uncommitted.txt'), 'x')

    const worktree = (await prepare(repo))!
    expect(worktree.branch).toBe('dc/todo-7')
    expect(await git(worktree.cwd, 'rev-parse', 'HEAD')).toBe(latest)
    expect(existsSync(join(worktree.cwd, 'uncommitted.txt'))).toBe(false)
    // upstream は付けない
    expect(await git(worktree.cwd, 'status', '-sb')).toBe('## dc/todo-7')
    expect(await git(repo, 'branch', '--show-current')).toBe('feature')
  })

  test('follows the remote default branch even when the local origin/HEAD differs', async () => {
    await git(repo, 'push', '-q', 'origin', 'staging:develop')
    await git(repo, 'fetch', '-q', 'origin')
    await git(repo, 'remote', 'set-head', 'origin', 'staging')
    const other = join(tmp, 'other')
    await git(tmp, 'clone', '-q', '-b', 'develop', origin, other)
    const develop = await commitFile(other, 'develop.txt')
    await git(other, 'push', '-q', 'origin', 'develop')
    await git(origin, 'symbolic-ref', 'HEAD', 'refs/heads/develop')

    const worktree = (await prepare(repo))!
    expect(await git(worktree.cwd, 'rev-parse', 'HEAD')).toBe(develop)
  })

  test('opens the same subdirectory inside the worktree', async () => {
    const worktree = (await prepare(join(repo, 'sub')))!
    expect(worktree.cwd).toBe(join(worktree.path, 'sub') + '/')
    expect(existsSync(join(worktree.cwd, 'a.txt'))).toBe(true)
  })

  test('reuses the todo worktree with its work, without contacting origin', async () => {
    const first = (await prepare(repo))!
    writeFileSync(join(first.cwd, 'wip.txt'), 'wip')
    rmSync(origin, { recursive: true })

    const second = (await prepare(repo))!
    expect(second.path).toBe(first.path)
    expect(existsSync(join(second.cwd, 'wip.txt'))).toBe(true)
    await second.discard()
    expect(existsSync(second.path)).toBe(true)
  })

  test('reopens the branch when only the worktree directory was deleted', async () => {
    const first = (await prepare(repo))!
    const done = await commitFile(first.cwd, 'done.txt')
    rmSync(first.path, { recursive: true })

    const second = (await prepare(repo))!
    expect(await git(second.cwd, 'rev-parse', 'HEAD')).toBe(done)
  })

  test('fails when origin cannot be reached, leaving nothing behind', async () => {
    rmSync(origin, { recursive: true })
    await expect(prepare(repo)).rejects.toThrow('worktree を用意できませんでした')
    expect(await git(repo, 'branch', '--list', 'dc/*')).toBe('')
  })

  test('fails for a directory that does not exist', async () => {
    await expect(prepare(join(tmp, 'missing'))).rejects.toThrow('worktree を用意できませんでした')
  })

  test('discard removes what it created', async () => {
    const worktree = (await prepare(repo))!
    await worktree.discard()
    expect(existsSync(worktree.path)).toBe(false)
    expect(await git(repo, 'branch', '--list', 'dc/*')).toBe('')
  })

  test('discard keeps a worktree that has changes', async () => {
    const worktree = (await prepare(repo))!
    writeFileSync(join(worktree.cwd, 'wip.txt'), 'wip')
    await worktree.discard()
    expect(existsSync(join(worktree.cwd, 'wip.txt'))).toBe(true)
  })
})

function fakeHerdr(failRun: boolean) {
  const cwds: string[] = []
  let sent = false
  const ids = { workspaceId: 'w1', tabId: 'w1:t1', paneId: 'w1:p1' }
  const client: HerdrClient = {
    async snapshot() { return { panes: [{ ...ids, agentStatus: sent ? 'working' : 'idle' }] } },
    async createWorkspace({ cwd }) { cwds.push(cwd); return ids },
    async runInPane() { if (failRun) throw new Error('pane run failed') },
    async submitPrompt() { sent = true },
    async sendKeys() {},
    async sendText() {},
    async readPane() { return '' },
    async focusTab() {},
    async closeWorkspace() {},
  }
  return { client, cwds }
}

describe('dispatchTodo with a worktree', () => {
  const run = (client: HerdrClient, db: ReturnType<typeof createDatabase>, todoId: number) =>
    dispatchTodo(db, client, todoId, {
      claudeBin: 'claude',
      worktree: { exec: spawnExec, root },
      sleep: async () => undefined,
      settleMs: 0,
    })

  test('starts in the worktree and keeps the todo workspacePath', async () => {
    const db = createDatabase(':memory:')
    const todo = todoRepo.create(db, { title: 't', workspacePath: repo })
    const herdr = fakeHerdr(false)
    const result = await run(herdr.client, db, todo.id)
    expect(herdr.cwds[0]!.startsWith(root)).toBe(true)
    expect(result.workspacePath).toBe(repo)
  })

  test('discards the new worktree when the agent fails to start', async () => {
    const db = createDatabase(':memory:')
    const todo = todoRepo.create(db, { title: 't', workspacePath: repo })
    const herdr = fakeHerdr(true)
    await expect(run(herdr.client, db, todo.id)).rejects.toThrow('pane run failed')
    expect(existsSync(herdr.cwds[0]!)).toBe(false)
    expect(await git(repo, 'branch', '--list', 'dc/*')).toBe('')
  })
})
