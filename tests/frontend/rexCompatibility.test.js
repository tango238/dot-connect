import { expect, test } from 'bun:test'
import { rexCompatibilityHtml } from '../../public/js/lib/rexCompatibility.js'

test('unknown/error status is distinct from installed, public and verified versions; HTML is escaped', () => {
  const html = rexCompatibilityHtml({
    installedVersion: '<unsafe>', status: 'unverified', dispatchAllowed: false,
    checkedAt: '2026-10-05T00:00:00Z', lastSuccessfulCheckAt: null, nextCheckAt: null,
    intervalMs: 86400_000, latestPublishedVersion: null, latestPublishedNote: '未確認',
    message: '<script>', operations: [{ label: '依頼送信', command: 'rex send', detected: true }],
    verifiedVersions: [{ version: '1.0.1', evidence: '実送信は未検証' }],
  }, true, 'API failed')
  for (const text of ['インストール済み', '最新公開版', '動作確認済み 1.0.1', '未確認の版', '停止中', 'disabled', '過去の結果', '&lt;unsafe&gt;', '&lt;script&gt;']) expect(html).toContain(text)
  expect(html).not.toContain('<script>')
})
