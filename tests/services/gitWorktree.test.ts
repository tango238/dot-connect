// 実際の git を一時ディレクトリで動かす(ネットワークは使わない: origin は
// ローカルの bare リポジトリ)。herdr はフェイク。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDatabase } from '../../src/db/database'
import * as promptHistoryRepo from '../../src/db/promptHistoryRepo'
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
  const commands: string[] = []
  // sendText(スラッシュコマンドの打ち込み)と submitPrompt を届いた順に
  const typed: string[] = []
  let sent = false
  const ids = { workspaceId: 'w1', tabId: 'w1:t1', paneId: 'w1:p1' }
  const client: HerdrClient = {
    async snapshot() { return { panes: [{ ...ids, agentStatus: sent ? 'working' : 'idle' }] } },
    async createWorkspace({ cwd }) { cwds.push(cwd); return ids },
    async runInPane(_paneId, command) { commands.push(command); if (failRun) throw new Error('pane run failed') },
    async submitPrompt(_paneId, text) { typed.push(text); sent = true },
    async sendKeys() {},
    async sendText(_paneId, text) { typed.push(text) },
    async readPane() { return '' },
    async focusTab() {},
    async closeWorkspace() {},
  }
  return { client, cwds, commands, typed }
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
    // 追加の作業ディレクトリが無ければ依頼文もコマンドも今まで通り
    expect(herdr.typed).toEqual(['t'])
    expect(herdr.commands).toEqual(['claude'])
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

describe('dispatchTodo with additional directories and worktrees', () => {
  const run = (client: HerdrClient, db: ReturnType<typeof createDatabase>, todoId: number, promptBody?: string) =>
    dispatchTodo(db, client, todoId, {
      claudeBin: 'claude',
      worktree: { exec: spawnExec, root },
      sleep: async () => undefined,
      settleMs: 0,
      deliveryConfirmTimeoutMs: 0,
      promptBody,
    })

  async function worktreeCount(dir: string): Promise<number> {
    return (await git(dir, 'worktree', 'list', '--porcelain')).split('\n').filter((l) => l.startsWith('worktree ')).length
  }

  // origin まで届いた2つ目のリポジトリ
  async function secondRepo(): Promise<string> {
    const otherOrigin = join(tmp, 'origin2.git')
    const repo2 = join(tmp, 'repo2')
    await git(tmp, 'init', '-q', '--bare', '-b', 'main', otherOrigin)
    await git(tmp, 'init', '-q', '-b', 'main', repo2)
    await git(repo2, 'remote', 'add', 'origin', otherOrigin)
    await commitFile(repo2, 'b.txt')
    await git(repo2, 'push', '-q', 'origin', 'main')
    return repo2
  }

  test('sibling subdirectories of one repo share a single worktree; a plain directory is used as is', async () => {
    mkdirSync(join(repo, 'sub2'))
    await commitFile(repo, join('sub2', 'c.txt'))
    await git(repo, 'push', '-q', 'origin', 'staging')
    const plain = join(tmp, 'plain')
    mkdirSync(plain)
    const db = createDatabase(':memory:')
    const todo = todoRepo.create(db, {
      title: 't',
      workspacePath: join(repo, 'sub'),
      additionalWorkspacePaths: [join(repo, 'sub2'), plain],
    })
    const herdr = fakeHerdr(false)
    await run(herdr.client, db, todo.id, '/pstack:poteto-mode 直す')

    expect(await worktreeCount(repo)).toBe(2)
    const worktree = join(herdr.cwds[0]!, '..')
    expect(herdr.cwds[0]).toBe(join(worktree, 'sub') + '/')
    expect(herdr.commands).toEqual([`claude --add-dir '${join(worktree, 'sub2')}/' '${plain}'`])
    expect(existsSync(join(worktree, 'sub2', 'c.txt'))).toBe(true)

    // スラッシュコマンドは先頭のまま、対応表は末尾
    expect(herdr.typed[0]).toBe('/pstack:poteto-mode ')
    const body = herdr.typed[1]!
    expect(body.startsWith('直す\n\n## 作業ディレクトリ\n')).toBe(true)
    expect(body).toContain(`- ${join(repo, 'sub')} → ${join(worktree, 'sub')}/`)
    expect(body).toContain(`- ${join(repo, 'sub2')} → ${join(worktree, 'sub2')}/`)
    expect(body).toContain(`- ${plain} → ${plain}`)
    // 履歴にはユーザーの依頼文だけ
    expect(promptHistoryRepo.listAll(db).map((h) => h.body)).toEqual(['/pstack:poteto-mode 直す'])
  })

  test('the repository root and its subdirectory share a single worktree', async () => {
    const db = createDatabase(':memory:')
    const todo = todoRepo.create(db, { title: 't', workspacePath: repo, additionalWorkspacePaths: [join(repo, 'sub')] })
    const herdr = fakeHerdr(false)
    await run(herdr.client, db, todo.id)
    expect(await worktreeCount(repo)).toBe(2)
    expect(herdr.commands).toEqual([`claude --add-dir '${join(herdr.cwds[0]!, 'sub')}/'`])
  })

  test('discards every new worktree, newest first, when the agent fails to start', async () => {
    const repo2 = await secondRepo()
    const db = createDatabase(':memory:')
    const todo = todoRepo.create(db, { title: 't', workspacePath: repo, additionalWorkspacePaths: [repo2] })
    const herdr = fakeHerdr(true)
    await expect(run(herdr.client, db, todo.id)).rejects.toThrow('pane run failed')
    expect(herdr.commands[0]).toContain('--add-dir')
    for (const dir of [repo, repo2]) {
      expect(await worktreeCount(dir)).toBe(1)
      expect(await git(dir, 'branch', '--list', 'dc/*')).toBe('')
    }
  })

  test('discards the worktrees already made when a later directory cannot be prepared, before herdr', async () => {
    const repo2 = await secondRepo()
    rmSync(join(tmp, 'origin2.git'), { recursive: true })
    const db = createDatabase(':memory:')
    const todo = todoRepo.create(db, { title: 't', workspacePath: repo, additionalWorkspacePaths: [repo2] })
    const herdr = fakeHerdr(false)
    await expect(run(herdr.client, db, todo.id)).rejects.toThrow('worktree を用意できませんでした')
    expect(herdr.cwds).toEqual([])
    expect(await worktreeCount(repo)).toBe(1)
    expect(await git(repo, 'branch', '--list', 'dc/*')).toBe('')
  })

  test('rejects a prompt that only the directory map pushes past the cap, discarding the worktree', async () => {
    const db = createDatabase(':memory:')
    const todo = todoRepo.create(db, { title: 't', workspacePath: repo, additionalWorkspacePaths: [join(repo, 'sub')] })
    const herdr = fakeHerdr(false)
    await expect(run(herdr.client, db, todo.id, 'x'.repeat(7990))).rejects.toThrow('プロンプトが長すぎます')
    expect(herdr.cwds).toEqual([])
    expect(await worktreeCount(repo)).toBe(1)
    expect(await git(repo, 'branch', '--list', 'dc/*')).toBe('')
  })
})
