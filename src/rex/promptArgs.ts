import { BadRequestError } from '../services/errors'

// 本文は JSON の引数(paste イベント)か `--` の後ろの引数で渡すので、先頭の
// ハイフンやオプション風の文字列に制限はない。argv に入れられない NUL だけ断る。
export function assertPromptTextSupported(text: string): void {
  if (text.includes('\0')) throw new BadRequestError('依頼文にNUL文字は使用できません')
}

export interface SlashPrompt {
  readonly command: string
  readonly body: string
}

// 「/コマンド 本文」の形なら2つに分ける。引数の無いコマンドや、"/Users/…" の
// ようなパスで始まる文は null。
export function splitSlashCommand(text: string): SlashPrompt | null {
  const match = /^\s*(\/[A-Za-z0-9_:.-]+)\s+(\S[\s\S]*)$/.exec(text)
  return match ? { command: match[1]!, body: match[2]! } : null
}
