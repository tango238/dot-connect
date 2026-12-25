package net.techsquare.dotconnect.data

import com.google.android.gms.tasks.Task
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.CollectionReference
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.MetadataChanges
import com.google.firebase.firestore.Query
import com.google.firebase.firestore.Source
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeout
import net.techsquare.dotconnect.model.Item
import net.techsquare.dotconnect.model.Write
import net.techsquare.dotconnect.model.sqlTimestamp
import java.time.LocalDate

/** 1日分の画面に要るもの一式。 */
data class Snapshot(
    val day: LocalDate,
    val todos: List<Item>,
    val rows: List<Item>,
    val milestones: List<Item>,
    /** Rex への投入用に登録された端末。 */
    val devices: List<Item> = emptyList(),
    val offline: Boolean = false,
    val pending: Boolean = false,
)

// Firestore の users/{uid}/records の読み書き。圏外では SDK の控えを使う。
class Store(private val records: CollectionReference) {

    private val alive get() = records.whereEqualTo("deleted", false)
    private val milestones get() = alive.whereEqualTo("kind", "milestone")
    private val devices get() = alive.whereEqualTo("kind", "device")
    private val openTodos get() = alive.whereEqualTo("kind", "todo").whereEqualTo("data.status", "open")

    // 完了は最近の分だけ。全件だと、履歴が増えるほど開くたびの読み取り(無料枠は
    // 1日5万)が増える。範囲条件と等値を混ぜると複合索引が要るので、削除済みは
    // 受け取ってから除く。
    private fun doneTodos() =
        records.whereGreaterThanOrEqualTo("data.completedAt", sqlTimestamp(System.currentTimeMillis() - DONE_DAYS * 86_400_000L))

    private fun dayRows(day: LocalDate) = alive.whereEqualTo("kind", "day").whereEqualTo("data.day", day.toString())

    private data class Part(val items: List<Item>, val offline: Boolean, val pending: Boolean)

    private fun listen(query: Query): Flow<Part> = callbackFlow {
        val registration = query.addSnapshotListener(MetadataChanges.INCLUDE) { snapshot, error ->
            if (error != null) close(error)
            else if (snapshot != null) {
                trySend(Part(snapshot.documents.mapNotNull(::toItem), snapshot.metadata.isFromCache, snapshot.metadata.hasPendingWrites()))
            }
        }
        awaitClose { registration.remove() }
    }

    fun watch(day: LocalDate): Flow<Snapshot> =
        combine(listen(openTodos), listen(doneTodos()), listen(dayRows(day)), listen(milestones), listen(devices)) { open, done, rows, milestones, devices ->
            val parts = listOf(open, done, rows, milestones, devices)
            Snapshot(day, merge(open.items, done.items), rows.items, milestones.items, devices.items, parts.any { it.offline }, parts.any { it.pending })
        }

    /** 作業ログ・PR のリンク・Rex への投入依頼。 */
    fun watchRelated(todoId: String): Flow<List<Item>> = callbackFlow {
        val registration = alive.whereEqualTo("data.todoId", todoId).addSnapshotListener { snapshot, error ->
            if (error != null) close(error) else trySend(snapshot?.documents.orEmpty().mapNotNull(::toItem))
        }
        awaitClose { registration.remove() }
    }

    /** ウィジェットと通知用に一度だけ読む。fresh でもつながらなければ控えを返す。 */
    suspend fun load(day: LocalDate, fresh: Boolean): Snapshot {
        if (fresh) {
            try {
                return withTimeout(FRESH_TIMEOUT_MS) { load(day, Source.SERVER) }
            } catch (_: TimeoutCancellationException) {
            } catch (_: com.google.firebase.firestore.FirebaseFirestoreException) {
            }
        }
        return load(day, Source.CACHE)
    }

    private suspend fun load(day: LocalDate, source: Source): Snapshot {
        suspend fun get(query: Query) = query.get(source).await().documents.mapNotNull(::toItem)
        return Snapshot(day, merge(get(openTodos), get(doneTodos())), get(dayRows(day)), emptyList(), offline = source == Source.CACHE)
    }

    fun newId(): String = records.document().id

    /** 圏外ではつながるまで完了しない。画面には先に反映されるので、ふつうは待たない。 */
    fun write(writes: List<Write>): Task<Void> {
        val batch = records.firestore.batch()
        for (write in writes) {
            batch.set(
                records.document(write.id),
                mapOf(
                    "kind" to write.kind,
                    "deleted" to false,
                    "editedAt" to write.editedAt,
                    "syncedAt" to FieldValue.serverTimestamp(),
                    "data" to write.data,
                ),
            )
        }
        return batch.commit()
    }

    companion object {
        private const val DONE_DAYS = 7
        private const val FRESH_TIMEOUT_MS = 6_000L

        /** ログインしていなければ null。 */
        fun current(): Store? {
            val uid = FirebaseAuth.getInstance().currentUser?.uid ?: return null
            return Store(FirebaseFirestore.getInstance().collection("users").document(uid).collection("records"))
        }

        // 完了の直後は両方に一瞬現れることがある。
        private fun merge(open: List<Item>, done: List<Item>) = (open + done).associateBy { it.id }.values.toList()

        private fun toItem(doc: DocumentSnapshot): Item? {
            if (doc.getBoolean("deleted") == true) return null
            @Suppress("UNCHECKED_CAST")
            val data = doc.get("data") as? Map<String, Any?> ?: return null
            return Item(doc.id, doc.getString("kind") ?: return null, doc.getLong("editedAt") ?: 0, data)
        }
    }
}
