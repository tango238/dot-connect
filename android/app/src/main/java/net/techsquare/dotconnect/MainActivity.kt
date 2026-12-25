package net.techsquare.dotconnect

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.ClearCredentialException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.lifecycleScope
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.firebase.FirebaseException
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.auth.GoogleAuthProvider
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import net.techsquare.dotconnect.data.DeviceKey
import net.techsquare.dotconnect.data.Snapshot
import net.techsquare.dotconnect.data.Store
import net.techsquare.dotconnect.model.Draft
import net.techsquare.dotconnect.model.Item
import net.techsquare.dotconnect.model.Write
import net.techsquare.dotconnect.model.addToTodayWrites
import net.techsquare.dotconnect.model.buildWrite
import net.techsquare.dotconnect.model.deviceWrite
import net.techsquare.dotconnect.model.dispatchWrite
import net.techsquare.dotconnect.model.draftFromShare
import net.techsquare.dotconnect.model.fingerprint
import net.techsquare.dotconnect.model.newTodoData
import net.techsquare.dotconnect.notify.Reminder
import net.techsquare.dotconnect.ui.Appearance
import net.techsquare.dotconnect.ui.DotConnectTheme
import net.techsquare.dotconnect.ui.HomeActions
import net.techsquare.dotconnect.ui.HomeScreen
import net.techsquare.dotconnect.ui.MessageScreen
import net.techsquare.dotconnect.ui.isDark
import net.techsquare.dotconnect.widget.TodayWidget
import java.security.GeneralSecurityException
import java.time.LocalDate

class MainActivity : ComponentActivity() {
    // ウィジェットの「＋」と「共有」で開く追加画面の下書き。
    private var draft by mutableStateOf<Draft?>(null)
    private var appearance by mutableStateOf(Appearance.System)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        appearance = Appearance.load(this)
        // 画面の回転などで作り直されたときに、同じ共有をもう一度開かない。
        if (savedInstanceState == null) draft = draftOf(intent)
        setContent {
            // ステータスバーの文字色も、選んだ明るさに合わせる。
            val dark = appearance.isDark()
            LaunchedEffect(dark) {
                val style = if (dark) SystemBarStyle.dark(Color.TRANSPARENT) else SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
                enableEdgeToEdge(style, style)
            }
            DotConnectTheme(appearance) {
                if (firebaseReady(this)) Root(draft, { draft = it }, appearance, ::choose)
                else MessageScreen("Firebase の設定がありません。google-services.json を入れてビルドし直してください。")
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        draftOf(intent)?.let { draft = it }
    }

    private fun choose(next: Appearance) {
        appearance = next
        Appearance.save(this, next)
        lifecycleScope.launch { TodayWidget.redraw(this@MainActivity) }
    }

    private fun draftOf(intent: Intent): Draft? = when (intent.action) {
        ACTION_ADD -> Draft("", "", today = true)
        Intent.ACTION_SEND -> draftFromShare(intent.getStringExtra(Intent.EXTRA_SUBJECT), intent.getStringExtra(Intent.EXTRA_TEXT))
        else -> null
    }

    companion object {
        const val ACTION_ADD = "net.techsquare.dotconnect.ADD"
    }
}

@Composable
private fun Root(draft: Draft?, onDraft: (Draft?) -> Unit, appearance: Appearance, onAppearance: (Appearance) -> Unit) {
    val context = LocalContext.current
    val auth = remember { FirebaseAuth.getInstance() }
    val scope = rememberCoroutineScope()
    var user by remember { mutableStateOf(auth.currentUser) }
    var message by remember { mutableStateOf<String?>(null) }
    DisposableEffect(auth) {
        val listener = FirebaseAuth.AuthStateListener { user = it.currentUser }
        auth.addAuthStateListener(listener)
        onDispose { auth.removeAuthStateListener(listener) }
    }

    val current = user
    if (current == null) {
        MessageScreen("自分の Google アカウントでログインしてください。", message, "Google でログイン") {
            scope.launch { message = signIn(context, auth) }
        }
    } else {
        SignedIn(current, draft, onDraft, appearance, onAppearance) { scope.launch { signOut(context, auth) } }
    }
}

@Composable
private fun SignedIn(
    user: FirebaseUser, draft: Draft?, onDraft: (Draft?) -> Unit,
    appearance: Appearance, onAppearance: (Appearance) -> Unit, onSignOut: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val store = remember(user.uid) { Store.current()!! }
    var day by remember { mutableStateOf(LocalDate.now()) }
    var snapshot by remember(user.uid) { mutableStateOf<Snapshot?>(null) }
    var failure by remember(user.uid) { mutableStateOf<String?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    var deviceKey by remember(user.uid) { mutableStateOf(DeviceKey.load()) }

    // 開いたまま日付が変わっていたら、戻ってきたときに新しい日へ切り替える。
    LifecycleResumeEffect(Unit) {
        day = LocalDate.now()
        onPauseOrDispose {}
    }
    LaunchedEffect(store, day) {
        store.watch(day)
            .catch { failure = if (isDenied(it)) denied(user) else "同期に失敗しました: ${it.message}" }
            .collect { snapshot = it }
    }
    LaunchedEffect(snapshot) {
        if (snapshot == null) return@LaunchedEffect
        delay(1_000) // 続けて届く変更をまとめる
        TodayWidget.redraw(context)
    }
    val askNotification = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    LaunchedEffect(Unit) {
        if (Build.VERSION.SDK_INT >= 33 && Reminder.settings(context).enabled) {
            askNotification.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    failure?.let {
        MessageScreen(it, null, "ログアウト", onSignOut)
        return
    }
    val data = snapshot
    if (data == null || data.day != day) {
        MessageScreen("読み込み中…")
        return
    }

    fun write(writes: List<Write>) {
        if (writes.isEmpty()) return
        store.write(writes).addOnFailureListener {
            message = if (isDenied(it)) "他の端末に新しい変更があったため、この編集は反映されませんでした" else "保存に失敗しました: ${it.message}"
        }
    }

    HomeScreen(
        data = data,
        email = user.email.orEmpty(),
        draft = draft,
        message = message,
        reminder = Reminder.settings(context),
        appearance = appearance,
        deviceId = deviceKey?.let { fingerprint(it.publicKey) },
        actions = object : HomeActions {
            override fun write(writes: List<Write>) = write(writes)
            override fun add(title: String, description: String, today: Boolean) {
                val now = System.currentTimeMillis()
                val id = store.newId()
                val todo = buildWrite(id, "todo", null, newTodoData(title, description, now), now)
                write(listOf(todo) + if (today) addToTodayWrites(data.todos, data.rows, day, id, now) else emptyList())
            }
            override fun openDraft(draft: Draft?) = onDraft(draft)
            override fun messageShown() { message = null }
            override fun related(todo: Item) = store.watchRelated(todo.id).catch { emit(emptyList()) }
            override fun saveReminder(settings: net.techsquare.dotconnect.notify.ReminderSettings) {
                Reminder.save(context, settings)
                if (Build.VERSION.SDK_INT >= 33 && settings.enabled) askNotification.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
            override fun saveAppearance(appearance: Appearance) = onAppearance(appearance)
            override fun registerDevice() {
                try {
                    val key = deviceKey ?: DeviceKey.create()
                    deviceKey = key
                    write(listOf(deviceWrite(key.publicKey, Build.MODEL, System.currentTimeMillis())))
                } catch (e: GeneralSecurityException) {
                    message = "この端末では鍵を作れませんでした: ${e.message}"
                }
            }
            override fun dispatch(todo: Item) {
                val key = deviceKey ?: return
                val request = dispatchWrite("dispatch-${store.newId()}", todo.id, fingerprint(key.publicKey), System.currentTimeMillis(), key::sign)
                write(listOf(request))
            }
            override fun signOut() = onSignOut()
        },
    )
}

private fun isDenied(error: Throwable) =
    error is FirebaseFirestoreException && error.code == FirebaseFirestoreException.Code.PERMISSION_DENIED

private fun denied(user: FirebaseUser) =
    "このアカウント(${user.email})は許可されていません。Firebase コンソールの allowedUsers に登録してから、開き直してください。"

/** 失敗したら理由を返す。 */
private suspend fun signIn(context: Context, auth: FirebaseAuth): String? {
    // google-services プラグインが作る値。名前で引くのは、設定ファイルなしでも
    // ビルドできるようにするため。
    @SuppressLint("DiscouragedApi")
    val id = context.resources.getIdentifier("default_web_client_id", "string", context.packageName)
    if (id == 0) return "google-services.json に Web クライアント ID がありません。Google ログインを有効にしてから取り直してください。"
    return try {
        val option = GetSignInWithGoogleOption.Builder(context.getString(id)).build()
        val result = CredentialManager.create(context)
            .getCredential(context, GetCredentialRequest.Builder().addCredentialOption(option).build())
        val token = GoogleIdTokenCredential.createFrom(result.credential.data).idToken
        auth.signInWithCredential(GoogleAuthProvider.getCredential(token, null)).await()
        null
    } catch (_: GetCredentialCancellationException) {
        null
    } catch (e: GetCredentialException) {
        "ログインできませんでした: ${e.message}。署名鍵の SHA-1 が Firebase に登録されているか確認してください。"
    } catch (e: FirebaseException) {
        "ログインできませんでした: ${e.message}"
    }
}

private suspend fun signOut(context: Context, auth: FirebaseAuth) {
    auth.signOut()
    // 次にログインした人が、前の人の承認で投入できないようにする。
    DeviceKey.delete()
    // 端末に残った控えも消す。失敗してもログアウトは済んでいるので続ける。
    val firestore = FirebaseFirestore.getInstance()
    try {
        firestore.terminate().await()
        firestore.clearPersistence().await()
    } catch (e: FirebaseFirestoreException) {
        Log.w("dot-connect", "控えを消せませんでした", e)
    }
    try {
        CredentialManager.create(context).clearCredentialState(ClearCredentialStateRequest())
    } catch (e: ClearCredentialException) {
        Log.w("dot-connect", "ログイン状態を消せませんでした", e)
    }
    TodayWidget.redraw(context)
}
