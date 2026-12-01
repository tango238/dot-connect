// 投入先の Claude Code で pstack の poteto-mode が使えるかを調べる。使えない
// 環境にスラッシュコマンドを送ると「Unknown command」になりタスクが始まらない
// ので、インストール済みかつ有効だと確認できたときだけ true を返す。

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const POTETO_MODE_COMMAND = '/pstack:poteto-mode'

const PSTACK_PREFIX = 'pstack@'
const POTETO_SKILL_PATH = join('skills', 'poteto-mode', 'SKILL.md')

type Json = Record<string, unknown>

function asObject(value: unknown): Json {
  return typeof value === 'object' && value !== null ? (value as Json) : {}
}

// 無い・読めない・壊れているファイルは「何も書かれていない」扱い。
function readJson(path: string): Json {
  try {
    return asObject(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    return {}
  }
}

// Claude Code と同じく、後のファイル(user → project → local)が勝つ。
function enabledPlugins(claudeConfigDir: string, workspacePath: string): Json {
  const files = [
    join(claudeConfigDir, 'settings.json'),
    join(workspacePath, '.claude', 'settings.json'),
    join(workspacePath, '.claude', 'settings.local.json'),
  ]
  return Object.assign({}, ...files.map((file) => asObject(readJson(file).enabledPlugins)))
}

export function hasPotetoMode(claudeConfigDir: string, workspacePath: string): boolean {
  const installed = asObject(readJson(join(claudeConfigDir, 'plugins', 'installed_plugins.json')).plugins)
  const enabled = enabledPlugins(claudeConfigDir, workspacePath)
  return Object.entries(installed).some(
    ([key, installs]) =>
      key.startsWith(PSTACK_PREFIX) &&
      enabled[key] === true &&
      Array.isArray(installs) &&
      installs.some((install) => {
        const path = asObject(install).installPath
        return typeof path === 'string' && existsSync(join(path, POTETO_SKILL_PATH))
      })
  )
}

// ユーザーが自分でスラッシュコマンドから書き始めた依頼文は、そのまま送る
// (コマンドは先頭の1つしか解釈されないので、前に足すと潰してしまう)。
export function withPotetoMode(prompt: string): string {
  return prompt.trimStart().startsWith('/') ? prompt : `${POTETO_MODE_COMMAND} ${prompt}`
}
