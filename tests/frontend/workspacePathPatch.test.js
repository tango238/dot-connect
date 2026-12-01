import { describe, expect, test } from 'bun:test'
import {
  appendWorkspacePathLine,
  buildAdditionalWorkspacePathsCreatePatch,
  buildAdditionalWorkspacePathsEditPatch,
  buildWorkspacePathCreatePatch,
  buildWorkspacePathEditPatch,
  parseWorkspacePathLines,
} from '../../public/js/lib/workspacePathPatch.js'

describe('buildWorkspacePathCreatePatch', () => {
  test('returns the path when a value is present', () => {
    expect(buildWorkspacePathCreatePatch('/Users/you/projects/my-app')).toEqual({
      workspacePath: '/Users/you/projects/my-app',
    })
  })

  test('trims surrounding whitespace', () => {
    expect(buildWorkspacePathCreatePatch('  /a/b  ')).toEqual({ workspacePath: '/a/b' })
  })

  test('omits the field entirely for an empty string (nothing to clear on create)', () => {
    expect(buildWorkspacePathCreatePatch('')).toEqual({})
  })
})

describe('buildWorkspacePathEditPatch', () => {
  test('returns the trimmed path when a value is present', () => {
    expect(buildWorkspacePathEditPatch('/Users/you/projects/my-app')).toEqual({
      workspacePath: '/Users/you/projects/my-app',
    })
  })

  test('trims surrounding whitespace', () => {
    expect(buildWorkspacePathEditPatch('  /a/b  ')).toEqual({ workspacePath: '/a/b' })
  })

  test('sends an explicit null to clear when the field is emptied', () => {
    expect(buildWorkspacePathEditPatch('')).toEqual({ workspacePath: null })
  })
})

describe('additional workspace paths', () => {
  test('parseWorkspacePathLines keeps one trimmed path per non-blank line', () => {
    expect(parseWorkspacePathLines('  /a  \n\n /b\r\n   ')).toEqual(['/a', '/b'])
  })

  test('the create patch omits the field when nothing is entered', () => {
    expect(buildAdditionalWorkspacePathsCreatePatch(' \n ')).toEqual({})
    expect(buildAdditionalWorkspacePathsCreatePatch('/a\n/b')).toEqual({ additionalWorkspacePaths: ['/a', '/b'] })
  })

  test('the edit patch always sends the list, [] when emptied (omitting would mean "unchanged")', () => {
    expect(buildAdditionalWorkspacePathsEditPatch('')).toEqual({ additionalWorkspacePaths: [] })
    expect(buildAdditionalWorkspacePathsEditPatch('/a\n')).toEqual({ additionalWorkspacePaths: ['/a'] })
  })

  test('appendWorkspacePathLine adds a picked path once', () => {
    expect(appendWorkspacePathLine('', '/a')).toBe('/a')
    expect(appendWorkspacePathLine('/a\n', '/b')).toBe('/a\n/b')
    expect(appendWorkspacePathLine('/a\n/b', '/a')).toBe('/a\n/b')
  })
})
