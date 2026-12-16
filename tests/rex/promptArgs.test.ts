import { describe, expect, test } from 'bun:test'
import { assertPromptTextSupported, splitSlashCommand } from '../../src/rex/promptArgs'

describe('assertPromptTextSupported', () => {
  test.each(['普通の依頼\n2行目', '--help', '--', '-日本語 "引用"', '--session=x'])('accepts %p', (text) => {
    expect(() => assertPromptTextSupported(text)).not.toThrow()
  })

  test('rejects NUL, which cannot be passed in argv', () => {
    expect(() => assertPromptTextSupported('a\0b')).toThrow(/NUL/)
  })
})


describe('splitSlashCommand', () => {
  test('separates a leading command from its body', () => {
    expect(splitSlashCommand('/pstack:poteto-mode 依頼\n2行目')).toEqual({ command: '/pstack:poteto-mode', body: '依頼\n2行目' })
  })

  test.each(['/compact', '/Users/me/app を直して', '普通の依頼'])('leaves %p alone', (text) => {
    expect(splitSlashCommand(text)).toBeNull()
  })
})
