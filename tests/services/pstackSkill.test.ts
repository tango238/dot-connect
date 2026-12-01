import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { hasPotetoMode, withPotetoMode } from '../../src/services/pstackSkill'

let root: string
let configDir: string
let workspace: string

function write(path: string, content: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
}

function installPstack(enabled: boolean): void {
  const installPath = join(root, 'cache', 'pstack')
  write(join(installPath, 'skills', 'poteto-mode', 'SKILL.md'), 'skill')
  write(join(configDir, 'plugins', 'installed_plugins.json'), {
    plugins: { 'pstack@cursor-plugins': [{ installPath }] },
  })
  write(join(configDir, 'settings.json'), { enabledPlugins: { 'pstack@cursor-plugins': enabled } })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pstack-'))
  configDir = join(root, 'config')
  workspace = join(root, 'workspace')
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('hasPotetoMode', () => {
  test('false when nothing is installed', () => {
    expect(hasPotetoMode(configDir, workspace)).toBe(false)
  })

  test('true when installed and enabled, false when disabled', () => {
    installPstack(true)
    expect(hasPotetoMode(configDir, workspace)).toBe(true)
    installPstack(false)
    expect(hasPotetoMode(configDir, workspace)).toBe(false)
  })

  test('the workspace settings override the user settings', () => {
    installPstack(true)
    write(join(workspace, '.claude', 'settings.local.json'), {
      enabledPlugins: { 'pstack@cursor-plugins': false },
    })
    expect(hasPotetoMode(configDir, workspace)).toBe(false)
  })

  test('false when the skill file is gone or the plugin list is broken', () => {
    installPstack(true)
    rmSync(join(root, 'cache'), { recursive: true })
    expect(hasPotetoMode(configDir, workspace)).toBe(false)
    write(join(configDir, 'plugins', 'installed_plugins.json'), '{broken')
    expect(hasPotetoMode(configDir, workspace)).toBe(false)
  })
})

describe('withPotetoMode', () => {
  test('prefixes a plain prompt and leaves a slash command alone', () => {
    expect(withPotetoMode('直して\n\n詳細')).toBe('/pstack:poteto-mode 直して\n\n詳細')
    expect(withPotetoMode('/dot-connect 依頼')).toBe('/dot-connect 依頼')
  })
})
