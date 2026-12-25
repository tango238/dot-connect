package net.techsquare.dotconnect

import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.GoogleAuthProvider
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeout
import net.techsquare.dotconnect.data.Store
import net.techsquare.dotconnect.model.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.net.HttpURLConnection
import java.net.URI
import java.time.LocalDate

/**
 * 本物の Firestore SDK と firestore.rules での確認。`bun run test:firebase:android`
 * で走る。ふつうのテストではエミュレータが無いので飛ばす。
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = android.app.Application::class)
class StoreEmulatorTest {
    private val firestoreHost: String? = System.getenv("FIRESTORE_EMULATOR_HOST")
    private val authHost: String? = System.getenv("FIREBASE_AUTH_EMULATOR_HOST")
    private val project = "demo-dot-connect"

    // SDK はメインスレッドにも仕事を積むので、回しながら待つ。
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    private fun <T> run(block: suspend () -> T): T {
        val result = CoroutineScope(Dispatchers.IO).async { withTimeout(20_000) { block() } }
        while (!result.isCompleted) {
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
        result.getCompletionExceptionOrNull()?.let { throw it }
        return result.getCompleted()
    }

    private fun signIn(email: String): Store {
        val context = ApplicationProvider.getApplicationContext<Context>()
        // SDK はプロセスに1つなので、2つ目のテストでは設定し直さない。
        if (FirebaseApp.getApps(context).isEmpty()) {
            FirebaseApp.initializeApp(
                context, FirebaseOptions.Builder().setProjectId(project).setApplicationId("1:1:android:1").setApiKey("fake-key").build(),
            )
            val (authName, authPort) = authHost!!.split(":")
            val (name, port) = firestoreHost!!.split(":")
            FirebaseAuth.getInstance().useEmulator(authName, authPort.toInt())
            FirebaseFirestore.getInstance().useEmulator(name, port.toInt())
        }
        val claims = """{"sub":"$email","email":"$email","email_verified":true}"""
        run { FirebaseAuth.getInstance().signInWithCredential(GoogleAuthProvider.getCredential(claims, null)).await() }
        return Store.current()!!
    }

    /** エミュレータの管理者として allowedUsers に登録する。 */
    private fun allow(email: String) {
        val url = "http://$firestoreHost/v1/projects/$project/databases/(default)/documents/allowedUsers?documentId=$email"
        val connection = URI(url).toURL().openConnection() as HttpURLConnection
        connection.requestMethod = "POST"
        connection.setRequestProperty("Authorization", "Bearer owner")
        connection.setRequestProperty("Content-Type", "application/json")
        connection.doOutput = true
        connection.outputStream.use { it.write("""{"fields":{}}""".toByteArray()) }
        assertEquals(200, connection.responseCode)
    }

    @Test fun writesPassRulesAndComeBack() {
        assumeTrue(firestoreHost != null && authHost != null)
        val email = "android-${System.nanoTime()}@example.com"
        allow(email)
        val store = signIn(email)
        val day = LocalDate.now()
        val now = System.currentTimeMillis()
        val todo = buildWrite("t1", "todo", null, newTodoData("電車で追加", "", now), now)
        run { store.write(listOf(todo) + addToTodayWrites(emptyList(), emptyList(), day, "t1", now)).await() }

        val watched = run { store.watch(day).first { it.todos.isNotEmpty() && it.rows.isNotEmpty() && !it.offline } }
        assertEquals(listOf("電車で追加"), todayTodos(watched.todos, watched.rows, day).map { it.title })

        // 完了しても今日のリストに残り、サーバーからも控えからも読める。
        run { store.write(listOf(toggleDone(watched.todos.single(), System.currentTimeMillis()))).await() }
        for (fresh in listOf(true, false)) assertEquals(true, run { store.load(day, fresh) }.todos.single().done)

        val log = buildWrite("c1", "comment", null, mapOf("todoId" to "t1", "body" to "ログ", "createdAt" to sqlTimestamp(now)), now)
        run { store.write(listOf(log)).await() }
        assertEquals("ログ", run { store.watchRelated("t1").first { it.size == 2 } }.first { it.kind == "comment" }.string("body"))

        // 端末の登録と投入依頼もルールを通り、TODO に関係するレコードとして読める。
        val pair = java.security.KeyPairGenerator.getInstance("EC").apply { initialize(256) }.generateKeyPair()
        val key = net.techsquare.dotconnect.data.DeviceKey(pair.public.encoded, pair.private)
        val request = dispatchWrite("dispatch-${store.newId()}", "t1", fingerprint(key.publicKey), now, key::sign)
        run { store.write(listOf(deviceWrite(key.publicKey, "Pixel", now), request)).await() }
        assertEquals(true, dispatchStatus(run { store.watchRelated("t1").first { it.size == 3 } }, now)!!.waiting)
        assertEquals(false, isTrusted(run { store.watch(day).first { it.devices.isNotEmpty() } }.devices, fingerprint(key.publicKey)))

        // 他の端末より古い編集はルールが断る。
        val stale = assertThrows(FirebaseFirestoreException::class.java) { run { store.write(listOf(todo.copy(editedAt = now - 1000))).await() } }
        assertEquals(FirebaseFirestoreException.Code.PERMISSION_DENIED, stale.code)
    }

    @Test fun unregisteredAccountIsDenied() {
        assumeTrue(firestoreHost != null && authHost != null)
        val store = signIn("stranger-${System.nanoTime()}@example.com")
        val error = assertThrows(FirebaseFirestoreException::class.java) { run { store.watch(LocalDate.now()).first { !it.offline } } }
        assertEquals(FirebaseFirestoreException.Code.PERMISSION_DENIED, error.code)
    }
}
