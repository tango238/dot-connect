import { expect, test } from 'bun:test'
import { cloudSyncHtml } from '../../public/js/lib/cloudSyncInfo.js'

const status = { connected: true, projectId: 'p', email: 'me@example.com', error: null, lastSyncedAt: null, pending: 0, devices: [] }

test('登録された端末を、確認コードと信頼の操作つきで出す', () => {
  const devices = [
    { fingerprint: 'aa', code: 'AAAA-1111-2222-3333', name: '<Pixel>', trusted: false },
    { fingerprint: 'bb', code: 'BBBB-1111-2222-3333', name: 'Tablet', trusted: true },
  ]
  const html = cloudSyncHtml({ ...status, devices }, false, '')
  expect(html).toContain('&lt;Pixel&gt; · AAAA-1111-2222-3333')
  expect(html).toContain('data-action="trust-cloud-device" data-fingerprint="aa"')
  expect(html).toContain('data-action="revoke-cloud-device" data-fingerprint="bb"')
  expect(html).toContain('確認なしに')
})

test('端末が無ければ、端末の欄を出さない', () => {
  expect(cloudSyncHtml(status, false, '')).not.toContain('cloud-device')
})
