import { initializeApp } from 'firebase/app'
import {
  GoogleAuthProvider,
  connectAuthEmulator,
  getAuth,
  onAuthStateChanged,
  signInWithCredential,
  signInWithPopup,
  signOut,
} from 'firebase/auth'
import {
  clearIndexedDbPersistence,
  connectFirestoreEmulator,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  terminate,
} from 'firebase/firestore'
import { moveId } from '../../public/js/lib/dayList.js'
import { levelOptions, priorityBadge } from '../../public/js/lib/priority.js'
import { escapeHtml } from '../../public/js/utils.js'
import {
  DESCRIPTION_MAX_LENGTH,
  TITLE_MAX_LENGTH,
  addToTodayWrites,
  buildRecord,
  connectionCode,
  filterTodos,
  localDate,
  newTodoData,
  removeFromTodayWrite,
  reorderWrites,
  sortTodos,
  todayTodos,
  toggleDoneChanges,
} from './lib/model.js'
import { createStore } from './store.js'

const $ = (selector) => document.querySelector(selector)
const main = $('#main')
const editor = $('#editor')
const TITLES = { today: '今日やること', todos: 'TODO', milestones: 'マイルストーン', settings: '設定' }

let config
let auth
let db
let store = null
let tab = 'today'
let day = localDate(new Date())
let search = ''
let stopTodo = () => {}
let toastTimer

function toast(message) {
  const el = $('#toast')
  el.textContent = message
  el.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (el.hidden = true), 5000)
}

function onStoreError(err) {
  if (err.code !== 'permission-denied') {
    toast(`同期に失敗しました: ${err.message}`)
    return
  }
  // 読めているなら、拒否は「他の端末の編集の方が新しい」。まだ読めて
  // いないなら、アカウントが許可されていない。
  if (store?.ready) toast('他の端末に新しい変更があったため、この編集は反映されませんでした')
  else renderDenied()
}

// ---------- 表示 ----------

// 同じ内容なら触らない。同期のたびに作り直すと、押している最中のボタンが消えて
// タップが効かなかったり、フォーカスが外れたりする。
const rendered = new WeakMap()
function setHtml(el, html) {
  if (rendered.get(el) === html) return false
  rendered.set(el, html)
  el.innerHTML = html
  return true
}

function metaHtml(todo) {
  const { milestones } = store.state
  const parts = []
  const badge = priorityBadge(todo)
  if (badge) parts.push(`<span class="prio">${escapeHtml(badge.label)}</span>`)
  if (todo.dueDate) {
    const overdue = todo.status !== 'done' && todo.dueDate < day
    parts.push(`<span class="${overdue ? 'overdue' : ''}">期限 ${escapeHtml(todo.dueDate)}${overdue ? '(超過)' : ''}</span>`)
  }
  const milestone = milestones.find((m) => m.id === todo.milestoneId)
  if (milestone) parts.push(`<span>${escapeHtml(milestone.title)}</span>`)
  return parts.length ? `<span class="meta">${parts.join('')}</span>` : ''
}

function todoRow(todo, buttons = '') {
  const done = todo.status === 'done'
  const id = escapeHtml(todo.id)
  return `<div class="row ${done ? 'done' : ''}">
    <button type="button" class="check" data-action="toggle" data-id="${id}" aria-label="${done ? '未完了に戻す' : '完了にする'}" aria-pressed="${done}"></button>
    <button type="button" class="open" data-action="edit" data-id="${id}"><span class="name">${escapeHtml(todo.title)}</span>${metaHtml(todo)}</button>
    ${buttons}
  </div>`
}

function iconButton(action, id, label, icon) {
  return `<button type="button" class="icon" data-action="${action}" data-id="${escapeHtml(id)}" aria-label="${label}">${icon}</button>`
}

function addForm(placeholder) {
  return `<form class="add" data-form="add">
    <input name="title" placeholder="${placeholder}" aria-label="${placeholder}" maxlength="${TITLE_MAX_LENGTH}" enterkeyhint="done" autocomplete="off">
    <button class="btn primary">追加</button>
  </form>`
}

function todayHtml({ todos, day: rows }) {
  const list = todayTodos(todos, rows, day)
  const items = list.map((t) =>
    todoRow(t, iconButton('up', t.id, '上へ', '↑') + iconButton('down', t.id, '下へ', '↓') + iconButton('unlist', t.id, '今日から外す', '✕'))
  )
  return `${addForm('今日やることを追加')}${items.join('') || '<p class="empty">まだありません。TODO の「＋」からも足せます。</p>'}`
}

function todoListHtml({ todos, day: rows }) {
  const found = filterTodos(todos, search)
  const listed = new Set(todayTodos(todos, rows, day).map((t) => t.id))
  const open = sortTodos(found.filter((t) => t.status !== 'done'))
  const done = found.filter((t) => t.status === 'done').sort((a, b) => b.completedAt.localeCompare(a.completedAt))
  return `${open.map((t) => todoRow(t, listed.has(t.id) ? '' : iconButton('list', t.id, '今日に追加', '＋'))).join('') || '<p class="empty">未完了の TODO はありません。</p>'}
    ${done.length ? `<h2>最近7日の完了</h2>${done.map((t) => todoRow(t)).join('')}` : ''}`
}

function milestonesHtml({ milestones, todos }) {
  const labels = { active: '進行中', skipped: '見送り', done: '完了' }
  return (
    Object.entries(labels)
      .map(([status, label]) => {
        const items = milestones.filter((m) => m.status === status)
        if (items.length === 0) return ''
        const cards = items.map((m) => {
          const open = todos.filter((t) => t.milestoneId === m.id && t.status !== 'done')
          return `<div class="card"><span class="name">${escapeHtml(m.title)}</span>
            <span class="meta">${m.targetDate ? `<span>期限 ${escapeHtml(m.targetDate)}</span>` : ''}<span>未完了 ${open.length}件</span></span>
            ${m.description ? `<p class="log">${escapeHtml(m.description)}</p>` : ''}</div>`
        })
        return `<h2>${label}</h2>${cards.join('')}`
      })
      .join('') || '<p class="empty">マイルストーンはありません。追加は Mac から行います。</p>'
  )
}

function settingsHtml() {
  return `<div class="card">
      <p>${escapeHtml(auth.currentUser?.email ?? '')}</p>
      <div class="actions"><button type="button" class="btn" data-action="sign-out">ログアウト</button></div>
    </div>
    <h2>Macと接続</h2>
    <div class="card">
      <p class="hint">Mac のブラウザでこの画面を開き、接続コードをコピーして、dot-connect の設定「スマホ同期」か移行スクリプトに貼り付けます。コードはパスワードと同じ扱いです。誰にも送らないでください。</p>
      <button type="button" class="btn primary" data-action="copy-code">接続コードをコピー</button>
    </div>`
}

function render() {
  const { offline, pending } = store.state
  $('#sync-state').textContent = pending ? (offline ? '圏外(未送信あり)' : '送信中…') : offline ? '圏外' : ''
  $('#title').textContent = TITLES[tab]
  for (const button of document.querySelectorAll('#tabs button')) {
    button.toggleAttribute('aria-current', button.dataset.tab === tab)
  }
  if (!store.ready) {
    setHtml(main, '<p class="empty">読み込み中…</p>')
    return
  }
  if (tab === 'settings') setHtml(main, settingsHtml())
  else if (tab === 'milestones') setHtml(main, milestonesHtml(store.state))
  else if (tab === 'todos') {
    // 入力欄は作り直さない: 他の端末の変更が届いたときに、入力が消えないように。
    if (!$('#todo-list')) {
      setHtml(main, `${addForm('TODO を追加')}<input type="search" id="search" placeholder="検索" aria-label="検索" style="margin-bottom:12px"><div id="todo-list"></div>`)
      $('#search').value = search
    }
    setHtml($('#todo-list'), todoListHtml(store.state))
  } else {
    const typed = $('#todo-list') ? null : $('form[data-form="add"] input')
    const keep = typed && { value: typed.value, focused: document.activeElement === typed }
    if (setHtml(main, todayHtml(store.state)) && keep) {
      const input = $('form[data-form="add"] input')
      input.value = keep.value
      if (keep.focused) input.focus()
    }
  }
}

function renderLogin() {
  $('#tabs').hidden = true
  $('#title').textContent = 'dot-connect'
  $('#sync-state').textContent = ''
  setHtml(
    main,
    `<div class="login"><p>自分の Google アカウントでログインしてください。</p>
    <button type="button" class="btn primary" data-action="sign-in">Google でログイン</button></div>`
  )
}

function renderDenied() {
  $('#tabs').hidden = true
  setHtml(
    main,
    `<div class="login"><p>このアカウント(${escapeHtml(auth.currentUser?.email ?? '')})は許可されていません。<br>Firebase コンソールの allowedUsers に登録してから、開き直してください。</p>
    <button type="button" class="btn" data-action="sign-out">ログアウト</button></div>`
  )
}

// ---------- 編集 ----------

function openEditor(todo) {
  const { milestones } = store.state
  // 完了・見送りのマイルストーンも、いま付いているものは選択肢に残す。
  const options = milestones
    .filter((m) => m.status === 'active' || m.id === todo.milestoneId)
    .map((m) => `<option value="${escapeHtml(m.id)}" ${m.id === todo.milestoneId ? 'selected' : ''}>${escapeHtml(m.title)}</option>`)
  // autofocus はフォーム自体に: 開いただけでキーボードが出ないように。
  editor.innerHTML = `<form tabindex="-1" autofocus data-form="edit" data-id="${escapeHtml(todo.id)}">
    <label>タイトル<input name="title" required maxlength="${TITLE_MAX_LENGTH}" value="${escapeHtml(todo.title)}"></label>
    <label>説明<textarea name="description" rows="6" maxlength="${Math.max(DESCRIPTION_MAX_LENGTH, todo.description.length)}">\n${escapeHtml(todo.description)}</textarea></label>
    <label>マイルストーン<select name="milestoneId"><option value="">なし</option>${options.join('')}</select></label>
    <label>期限<input type="date" name="dueDate" value="${escapeHtml(todo.dueDate ?? '')}"></label>
    <div class="pair">
      <label>緊急度<select name="urgency">${levelOptions(todo.urgency)}</select></label>
      <label>重要度<select name="importance">${levelOptions(todo.importance)}</select></label>
    </div>
    <div class="actions">
      <button type="button" class="btn start" data-action="toggle" data-id="${escapeHtml(todo.id)}">${todo.status === 'done' ? '未完了に戻す' : '完了にする'}</button>
      <button type="button" class="btn" data-action="close-editor">閉じる</button>
      <button class="btn primary">保存</button>
    </div>
  </form><div id="related"></div>`
  editor.showModal()
  stopTodo()
  stopTodo = store.watchTodo(todo.id, renderRelated)
}

function renderRelated(items) {
  const el = $('#related')
  if (!el) return
  const prs = items.filter((i) => i.kind === 'pullRequest' && i.url.startsWith('https://github.com/'))
  const comments = items.filter((i) => i.kind === 'comment').sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  el.innerHTML = `${prs.length ? `<h2>PullRequest</h2>${prs.map((p) => `<p class="log"><a href="${escapeHtml(p.url)}" target="_blank" rel="noopener">${escapeHtml(p.title ?? p.url)}</a></p>`).join('')}` : ''}
    ${comments.length ? `<h2>作業ログ</h2>${comments.map((c) => `<p class="log"><time>${escapeHtml(new Date(`${c.createdAt.replace(' ', 'T')}Z`).toLocaleString('ja-JP'))}</time>${escapeHtml(c.body)}</p>`).join('')}` : ''}`
}

function findTodo(id) {
  return store.state.todos.find((t) => t.id === id)
}

function saveTodo(todo, changes) {
  store.write([{ id: todo.id, record: buildRecord('todo', todo.record, changes, Date.now()) }])
}

function addTodo(title) {
  const now = Date.now()
  const id = store.newId()
  const todo = { id, record: buildRecord('todo', null, newTodoData({ title }, now), now) }
  const { todos, day: rows } = store.state
  store.write([todo, ...(tab === 'today' ? addToTodayWrites(todos, rows, day, id, now) : [])])
}

async function copyCode() {
  const user = auth.currentUser
  const code = connectionCode({
    projectId: config.projectId,
    apiKey: config.apiKey,
    uid: user.uid,
    email: user.email ?? '',
    refreshToken: user.refreshToken,
  })
  await navigator.clipboard.writeText(code)
  toast('接続コードをコピーしました。貼り付けたら、クリップボードには残さないでください')
}

async function signIn() {
  if (config.emulators) {
    // 開発用(エミュレータ)。本番の設定には emulators が無い。
    const claims = JSON.stringify({ sub: 'dev', email: 'dev@example.com', email_verified: true })
    await signInWithCredential(auth, GoogleAuthProvider.credential(claims))
  } else {
    await signInWithPopup(auth, new GoogleAuthProvider())
  }
}

async function leave() {
  if (store?.state.pending && !confirm('まだ送信していない変更があります。ログアウトすると失われます。続けますか？')) return
  store?.stop()
  store = null
  await signOut(auth)
  // 端末に残った控えも消す。
  await terminate(db)
  await clearIndexedDbPersistence(db).catch(() => {})
  location.reload()
}

const actions = {
  'sign-in': signIn,
  'sign-out': leave,
  'copy-code': copyCode,
  'close-editor': () => editor.close(),
  edit: (id) => openEditor(findTodo(id)),
  toggle(id) {
    const todo = findTodo(id)
    saveTodo(todo, toggleDoneChanges(todo, Date.now()))
    if (editor.open) editor.close()
  },
  list(id) {
    store.write(addToTodayWrites(store.state.todos, store.state.day, day, id, Date.now()))
    toast('今日やることに追加しました')
  },
  unlist: (id) => store.write([removeFromTodayWrite(store.state.day, day, id, Date.now())]),
  up: (id) => move(id, -1),
  down: (id) => move(id, 1),
}

function move(id, delta) {
  const { todos, day: rows } = store.state
  const ids = todayTodos(todos, rows, day).map((t) => t.id)
  store.write(reorderWrites(rows, day, moveId(ids, id, delta), Date.now()))
}

document.addEventListener('click', async (ev) => {
  const button = ev.target.closest('[data-action], [data-tab]')
  if (!button) return
  if (button.dataset.tab) {
    tab = button.dataset.tab
    render()
    scrollTo(0, 0)
    return
  }
  try {
    await actions[button.dataset.action](button.dataset.id)
  } catch (err) {
    if (err.code !== 'auth/popup-closed-by-user') toast(err.message)
  }
})

document.addEventListener('submit', (ev) => {
  ev.preventDefault()
  const form = ev.target
  const values = Object.fromEntries(new FormData(form))
  const title = values.title.trim()
  if (!title) return
  if (form.dataset.form === 'add') {
    form.reset()
    addTodo(title)
    return
  }
  const todo = findTodo(form.dataset.id)
  editor.close()
  if (!todo) {
    toast('この TODO は削除されています')
    return
  }
  saveTodo(todo, {
    title,
    description: values.description.replace(/\r\n/g, '\n').trim(),
    milestoneId: values.milestoneId || null,
    dueDate: values.dueDate || null,
    urgency: Number(values.urgency),
    importance: Number(values.importance),
  })
})

document.addEventListener('input', (ev) => {
  if (ev.target.id !== 'search') return
  search = ev.target.value
  render()
})

editor.addEventListener('close', () => {
  stopTodo()
  stopTodo = () => {}
})

// 開いたまま日付が変わったら、次に見たときに新しい日のリストへ切り替える。
document.addEventListener('visibilitychange', () => {
  const today = localDate(new Date())
  if (document.hidden || store === null || today === day) return
  day = today
  store.showDay(day)
  render()
})

async function start() {
  // Hosting が、紐付いた Web アプリの設定をこの URL で配る。設定をリポジトリに
  // 書かずに済む。
  const res = await fetch('/__/firebase/init.json')
  if (!res.ok) throw new Error('Firebase の設定を読めません')
  config = await res.json()
  const app = initializeApp(config)
  auth = getAuth(app)
  db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) })
  if (config.emulators) {
    connectAuthEmulator(auth, config.emulators.auth, { disableWarnings: true })
    connectFirestoreEmulator(db, ...config.emulators.firestore)
  }
  onAuthStateChanged(auth, (user) => {
    store?.stop()
    store = null
    if (!user) {
      renderLogin()
      return
    }
    store = createStore(db, user.uid, { onChange: () => store && render(), onError: onStoreError })
    store.showDay(day)
    $('#tabs').hidden = false
    render()
  })
  navigator.serviceWorker?.register('/sw.js').catch(() => {})
}

start().catch((err) => {
  main.innerHTML = `<p class="empty">${escapeHtml(err.message)}。Hosting に Web アプリが紐付いているか確認してください。</p>`
})
