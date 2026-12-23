// Firestore との読み書き。購読したデータを state にまとめ、変わるたびに
// onChange を呼ぶ。圏外でも SDK の控え(IndexedDB)で読み書きできる。

import {
  collection,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from 'firebase/firestore'
import { sqlTimestamp, toItem } from './lib/model.js'

// 完了した TODO をさかのぼる日数。全件を購読すると、履歴が増えるほど開くたびの
// 読み取り(無料枠は1日5万)が増えるため。
const DONE_DAYS = 7

export function createStore(db, uid, { onChange, onError }) {
  const records = collection(db, 'users', uid, 'records')
  const alive = where('deleted', '==', false)
  const parts = { milestones: [], open: [], done: [], day: [] }
  const loaded = new Set()
  const pendingParts = new Set()
  let offline = false
  let stopDay = () => {}
  const stops = []

  function listen(name, ...constraints) {
    return onSnapshot(
      query(records, ...constraints),
      { includeMetadataChanges: true },
      (snapshot) => {
        parts[name] = snapshot.docs.filter((d) => !d.data().deleted).map((d) => toItem(d.id, d.data()))
        loaded.add(name)
        offline = snapshot.metadata.fromCache
        if (snapshot.metadata.hasPendingWrites) pendingParts.add(name)
        else pendingParts.delete(name)
        onChange()
      },
      onError
    )
  }

  stops.push(
    listen('milestones', where('kind', '==', 'milestone'), alive),
    listen('open', where('kind', '==', 'todo'), alive, where('data.status', '==', 'open')),
    // completedAt を持つのは TODO だけ。範囲条件と等値を混ぜると複合索引が要る
    // ので、削除済みは受け取ってから除く。
    listen('done', where('data.completedAt', '>=', sqlTimestamp(Date.now() - DONE_DAYS * 86_400_000)))
  )

  return {
    get ready() {
      return loaded.has('milestones') && loaded.has('open') && loaded.has('day')
    },
    get state() {
      // 完了の直後は open と done の両方に一瞬現れることがある。
      const todos = new Map([...parts.open, ...parts.done].map((t) => [t.id, t]))
      return { milestones: parts.milestones, todos: [...todos.values()], day: parts.day, offline, pending: pendingParts.size > 0 }
    },
    showDay(day) {
      stopDay()
      parts.day = []
      loaded.delete('day')
      stopDay = listen('day', where('kind', '==', 'day'), alive, where('data.day', '==', day))
    },
    /** 作業ログと PR。開いている TODO の分だけ購読する。 */
    watchTodo(todoId, listener) {
      return onSnapshot(
        query(records, alive, where('data.todoId', '==', todoId)),
        (snapshot) => listener(snapshot.docs.map((d) => ({ ...toItem(d.id, d.data()), kind: d.data().kind }))),
        onError
      )
    },
    newId: () => doc(records).id,
    /** @param {{ id: string, record: object }[]} writes */
    write(writes) {
      if (writes.length === 0) return
      const batch = writeBatch(db)
      for (const { id, record } of writes) batch.set(doc(records, id), { ...record, syncedAt: serverTimestamp() })
      // 待たない: 圏外では、つながるまで完了しない。画面には先に反映される。
      batch.commit().catch(onError)
    },
    stop() {
      stopDay()
      for (const stop of stops) stop()
    },
  }
}
