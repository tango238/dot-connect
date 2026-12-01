// 投入用の git worktree。作業ディレクトリが git リポジトリなら、origin の
// デフォルトブランチを取り直し、そこから TODO ごとのブランチ dc/todo-<id> を
// 切った worktree でエージェントを起動する。元の作業ツリーは触らない。
//
// `herdr worktree create` は使わない: herdr 0.9.3 では元のリポジトリ用の
// ワークスペースまで開き、起動場所も worktree の最上位に固定され、ブランチが
// origin/<default> を追跡する。
//
// 途中で失敗したら投入ごと中止する(元の作業ディレクトリへは逃げない)。
// 一度投入できた worktree は未コミット・未 push の作業が残りうるので消さない。

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { ExecFn, ExecResult } from '../herdr/exec'
import { logger } from '../logger'
import { ConflictError } from './errors'

const LOCAL_TIMEOUT_MS = 10_000
const LS_REMOTE_TIMEOUT_MS = 30_000
const FETCH_TIMEOUT_MS = 90_000
const CHECKOUT_TIMEOUT_MS = 60_000

// LC_ALL: stderr の文言で「git リポジトリではない」を見分ける。
// GIT_TERMINAL_PROMPT: 認証の入力待ちで固まらず、すぐ失敗させる。
const GIT_ENV = { LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' }

export interface WorktreeOptions {
  readonly exec: ExecFn
  /** worktree を作る親ディレクトリ。 */
  readonly root: string
}

export interface DispatchWorktree {
  /** エージェントを起動するディレクトリ。作業ディレクトリがリポジトリの
   * サブディレクトリなら、worktree 内の同じ場所。 */
  readonly cwd: string
  readonly path: string
  readonly branch: string
  /** 今回作ったものだけを片付ける(投入に失敗したとき用)。再利用した
   * worktree では何もしない。例外は投げない。 */
  discard(): Promise<void>
}

export function worktreeBranchFor(todoId: number): string {
  return `dc/todo-${todoId}`
}

function failure(step: string, detail: string): ConflictError {
  return new ConflictError(`投入用の worktree を用意できませんでした(${step}): ${detail}`, {
    code: 'worktree_failed',
  })
}

async function runGit(
  exec: ExecFn,
  dir: string,
  args: string[],
  timeoutMs: number
): Promise<ExecResult> {
  try {
    return await exec(['git', '-C', dir, ...args], { timeoutMs, env: GIT_ENV })
  } catch (err) {
    throw failure(`git ${args[0]}`, err instanceof Error ? err.message : String(err))
  }
}

async function git(exec: ExecFn, dir: string, args: string[], timeoutMs = LOCAL_TIMEOUT_MS): Promise<string> {
  const result = await runGit(exec, dir, args, timeoutMs)
  if (result.exitCode !== 0) {
    throw failure(`git ${args[0]}`, result.stderr.trim() || `exit ${result.exitCode}`)
  }
  return result.stdout
}

interface Repository {
  /** 全 worktree で共通の .git ディレクトリ。リポジトリの識別に使う。 */
  readonly commonDir: string
  /** 作業ディレクトリのリポジトリ内の位置("" か "sub/dir/")。 */
  readonly prefix: string
}

// git リポジトリでなければ null。それ以外の失敗(ディレクトリが無い、所有者の
// 確認で拒否された等)は、リポジトリなのに素通りしないよう中止する。
async function findRepository(exec: ExecFn, workspacePath: string): Promise<Repository | null> {
  const result = await runGit(
    exec,
    workspacePath,
    ['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-prefix'],
    LOCAL_TIMEOUT_MS
  )
  if (result.exitCode !== 0) {
    if (result.stderr.includes('not a git repository')) return null
    throw failure('git rev-parse', result.stderr.trim() || `exit ${result.exitCode}`)
  }
  const [commonDir = '', prefix = ''] = result.stdout.split('\n')
  return { commonDir, prefix }
}

// `git worktree list --porcelain` から branch をチェックアウトしている場所を探す。
export function findWorktreeOfBranch(porcelain: string, branch: string): string | null {
  for (const block of porcelain.split('\n\n')) {
    const lines = block.split('\n')
    if (lines.includes(`branch refs/heads/${branch}`)) {
      return lines.find((line) => line.startsWith('worktree '))?.slice('worktree '.length) ?? null
    }
  }
  return null
}

export function parseDefaultBranch(lsRemoteOutput: string): string | null {
  return /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(lsRemoteOutput)?.[1] ?? null
}

// 手元の origin/HEAD は古いことがあるので、毎回リモートに聞く。
async function fetchDefaultBranch(exec: ExecFn, workspacePath: string): Promise<string> {
  const output = await git(exec, workspacePath, ['ls-remote', '--symref', 'origin', 'HEAD'], LS_REMOTE_TIMEOUT_MS)
  const branch = parseDefaultBranch(output)
  if (branch === null) {
    throw failure('git ls-remote', 'origin のデフォルトブランチが分かりません')
  }
  const ref = `refs/remotes/origin/${branch}`
  await git(exec, workspacePath, ['fetch', 'origin', `+refs/heads/${branch}:${ref}`], FETCH_TIMEOUT_MS)
  return ref
}

function worktreePathFor(root: string, repository: Repository, todoId: number): string {
  // 同じ名前のリポジトリが別の場所にあっても衝突しないよう、パスのハッシュを足す。
  const name = basename(dirname(repository.commonDir))
  const hash = createHash('sha256').update(repository.commonDir).digest('hex').slice(0, 8)
  return join(root, `${name}-${hash}`, `todo-${todoId}`)
}

async function branchExists(exec: ExecFn, dir: string, branch: string): Promise<boolean> {
  const result = await runGit(exec, dir, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], LOCAL_TIMEOUT_MS)
  return result.exitCode === 0
}

// --force なしの remove は変更があれば断る。ブランチは作った時点から
// 動いていないときだけ消える(update-ref の第3引数)。
async function discardWorktree(
  exec: ExecFn,
  workspacePath: string,
  path: string,
  createdBranch: { readonly name: string; readonly commit: string } | null
): Promise<void> {
  try {
    await git(exec, workspacePath, ['worktree', 'remove', path])
    if (createdBranch !== null) {
      await git(exec, workspacePath, ['update-ref', '-d', `refs/heads/${createdBranch.name}`, createdBranch.commit])
    }
  } catch (err) {
    logger.warn('Could not discard the worktree of a failed dispatch', {
      path,
      message: err instanceof Error ? err.message : String(err),
    })
  }
}

async function withSubdirectory(worktree: Omit<DispatchWorktree, 'cwd'>, prefix: string): Promise<DispatchWorktree> {
  const cwd = join(worktree.path, prefix)
  if (!existsSync(cwd)) {
    await worktree.discard()
    throw failure('作業ディレクトリ', `${prefix} が ${worktree.branch} にありません`)
  }
  return { ...worktree, cwd }
}

/**
 * workspacePath が git リポジトリでなければ null(呼び出し側はそのまま使う)。
 * TODO のブランチがすでにあれば、fetch せずにその続きから使う。
 */
export async function prepareDispatchWorktree(
  options: WorktreeOptions,
  workspacePath: string,
  todoId: number
): Promise<DispatchWorktree | null> {
  const { exec, root } = options
  const repository = await findRepository(exec, workspacePath)
  if (repository === null) return null

  const branch = worktreeBranchFor(todoId)
  const registered = findWorktreeOfBranch(
    await git(exec, workspacePath, ['worktree', 'list', '--porcelain']),
    branch
  )
  if (registered !== null && existsSync(registered)) {
    logger.info('Reusing the worktree of this todo', { todoId, path: registered, branch })
    return withSubdirectory({ path: registered, branch, discard: async () => undefined }, repository.prefix)
  }

  const path = worktreePathFor(root, repository, todoId)
  if (await branchExists(exec, workspacePath, branch)) {
    // worktree だけ消されている。ブランチの作業は残っているのでそれを開く。
    // -f は、消された worktree の登録が残っていても作り直すため。
    await git(exec, workspacePath, ['worktree', 'add', '-f', path, branch], CHECKOUT_TIMEOUT_MS)
    return withSubdirectory(
      { path, branch, discard: () => discardWorktree(exec, workspacePath, path, null) },
      repository.prefix
    )
  }

  const base = await fetchDefaultBranch(exec, workspacePath)
  const commit = (await git(exec, workspacePath, ['rev-parse', '--verify', `${base}^{commit}`])).trim()
  // --no-track: origin/<default> を追跡させると、設定次第で git push が
  // デフォルトブランチへ向かう。
  await git(exec, workspacePath, ['worktree', 'add', '--no-track', '-b', branch, path, commit], CHECKOUT_TIMEOUT_MS)
  logger.info('Created a worktree for dispatch', { todoId, path, branch, base })
  return withSubdirectory(
    { path, branch, discard: () => discardWorktree(exec, workspacePath, path, { name: branch, commit }) },
    repository.prefix
  )
}
