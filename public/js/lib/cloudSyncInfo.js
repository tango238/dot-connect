// 設定ダイアログの「スマホ同期」欄の HTML を組み立てる純粋関数。

import { escapeHtml } from '../utils.js'

function statusText(status) {
  if (status.error) return `⚠ ${status.error}`
  const parts = [status.lastSyncedAt ? `${new Date(status.lastSyncedAt).toLocaleString('ja-JP')} に同期` : 'まだ同期していません']
  if (status.pending > 0) parts.push(`未送信 ${status.pending}件`)
  return parts.join(' · ')
}

// 信頼した端末は Mac での確認なしに Rex へ投入できるので、承認の前に
// 確認コードを見比べてもらう。
function devicesHtml(devices, disabled) {
  if (!devices || devices.length === 0) return ''
  const rows = devices
    .map((device) => {
      const button = device.trusted
        ? `<button type="button" class="btn btn-ghost" data-action="revoke-cloud-device" data-fingerprint="${escapeHtml(device.fingerprint)}" ${disabled}>信頼を取り消す</button>`
        : `<button type="button" class="btn" data-action="trust-cloud-device" data-fingerprint="${escapeHtml(device.fingerprint)}" ${disabled}>信頼する</button>`
      return `<div class="settings-row">
      <div class="settings-label">${device.trusted ? '信頼済み' : '未承認'}</div>
      <div class="settings-value">${escapeHtml(device.name)} · ${escapeHtml(device.code)}</div>
      ${button}
    </div>`
    })
    .join('')
  return `${rows}
    <p class="field-hint">信頼した端末は、この Mac での確認なしに TODO を Rex へ投入できます。確認コードがスマホの「設定」の表示と同じことを確かめてから信頼してください。</p>`
}

/**
 * @param {object|null} status GET /api/cloud-sync の結果(未取得なら null)
 * @param {boolean} busy
 * @param {string} error 直前の操作の失敗
 */
export function cloudSyncHtml(status, busy, error) {
  const disabled = busy ? 'disabled' : ''
  const errorHtml = error ? `<p class="field-hint settings-calendar-status is-error">⚠ ${escapeHtml(error)}</p>` : ''
  if (status === null) {
    return `<div class="settings-row"><div class="settings-label">スマホ同期</div><div class="settings-value">${error ? '' : '読み込み中…'}</div></div>${errorHtml}`
  }
  if (!status.connected) {
    return `<div class="settings-row">
      <div class="settings-label">スマホ同期</div>
      <div class="settings-value settings-edit">
        <input type="password" id="settings-cloud-code" placeholder="接続コード(dc1.…)" aria-label="接続コード" autocomplete="off" spellcheck="false" ${disabled}>
      </div>
      <button type="button" class="btn btn-accent" data-action="connect-cloud-sync" ${disabled}>${busy ? '接続中…' : '接続'}</button>
    </div>
    ${errorHtml}
    <p class="field-hint">Firebase で公開した自分用の Web 画面を開き、「設定」→「Macと接続」でコピーした接続コードを貼り付けると、TODO・マイルストーン・今日やることリストをスマホと同期します。接続コードはパスワードと同じ扱いです。共有しないでください。</p>`
  }
  return `<div class="settings-row">
      <div class="settings-label">スマホ同期</div>
      <div class="settings-value">${escapeHtml([status.projectId, status.email].filter(Boolean).join(' / '))}</div>
      <button type="button" class="btn" data-action="run-cloud-sync" ${disabled}>${busy ? '同期中…' : '今すぐ同期'}</button>
      <button type="button" class="btn btn-ghost" data-action="disconnect-cloud-sync" ${disabled}>接続を外す</button>
    </div>
    <p class="field-hint settings-calendar-status ${status.error ? 'is-error' : ''}">${escapeHtml(statusText(status))}</p>
    ${errorHtml}
    ${devicesHtml(status.devices, disabled)}`
}
