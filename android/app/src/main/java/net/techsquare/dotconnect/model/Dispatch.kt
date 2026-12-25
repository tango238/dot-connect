package net.techsquare.dotconnect.model

import java.security.MessageDigest
import java.util.Base64

// Rex への投入依頼。Mac(src/cloud/remoteDispatch.ts)は、自分で信頼した端末の
// 署名が付いた依頼だけを投入する。形は tests/fixtures/dispatch-signature.json で
// Mac 側とそろえる。

/** Mac が依頼を受け付ける時間。過ぎたら「応答なし」と見なす。 */
const val DISPATCH_TTL_MS = 10 * 60_000L

/** 公開鍵(X.509 SubjectPublicKeyInfo)の SHA-256。端末の ID になる。 */
fun fingerprint(publicKey: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(publicKey).joinToString("") { "%02x".format(it) }

/** Mac の画面と見比べる確認コード。 */
fun deviceCode(fingerprint: String): String = fingerprint.take(16).uppercase().chunked(4).joinToString("-")

fun deviceRecordId(fingerprint: String) = "device-$fingerprint"

/** 署名の対象。 */
fun dispatchMessage(deviceId: String, requestId: String, todoId: String, requestedAt: Long): String =
    listOf("dot-connect-dispatch-v1", deviceId, requestId, todoId, requestedAt).joinToString("\n")

/** この端末の登録。trusted は Mac が書く表示用の印で、こちらからは立てない。 */
fun deviceWrite(publicKey: ByteArray, name: String, now: Long): Write {
    val data = mapOf(
        "name" to name.trim().take(100).ifEmpty { "Android" },
        "publicKey" to Base64.getEncoder().encodeToString(publicKey),
        "createdAt" to sqlTimestamp(now),
        "trusted" to false,
    )
    return buildWrite(deviceRecordId(fingerprint(publicKey)), "device", null, data, now)
}

fun dispatchWrite(requestId: String, todoId: String, deviceId: String, now: Long, sign: (ByteArray) -> ByteArray): Write {
    val signature = sign(dispatchMessage(deviceId, requestId, todoId, now).toByteArray())
    val data = mapOf(
        "todoId" to todoId,
        "deviceId" to deviceId,
        "requestedAt" to now,
        "signature" to Base64.getEncoder().encodeToString(signature),
        "state" to "requested",
        "message" to null,
        "handledAt" to null,
    )
    return buildWrite(requestId, "dispatch", null, data, now)
}

fun isTrusted(devices: List<Item>, deviceId: String?): Boolean =
    deviceId != null && devices.any { it.id == deviceRecordId(deviceId) && it.data["trusted"] == true }

data class DispatchStatus(val text: String, val waiting: Boolean = false, val failed: Boolean = false)

/** TODO に関係するレコードから、いちばん新しい依頼の状況。依頼が無ければ null。 */
fun dispatchStatus(related: List<Item>, now: Long): DispatchStatus? {
    fun requestedAt(item: Item) = (item.data["requestedAt"] as? Number)?.toLong() ?: 0
    val latest = related.filter { it.kind == "dispatch" }.maxByOrNull(::requestedAt) ?: return null
    val message = latest.stringOrNull("message")
    return when (latest.string("state")) {
        "done" -> DispatchStatus(message ?: "Rex に投入しました")
        "failed" -> DispatchStatus("投入できませんでした: ${message ?: "理由は Mac で確認してください"}", failed = true)
        else ->
            if (now - requestedAt(latest) > DISPATCH_TTL_MS) {
                DispatchStatus("Mac から応答がありませんでした。Mac でアプリが動いているか確認してください", failed = true)
            } else {
                DispatchStatus("投入を依頼しました。Mac の応答を待っています(15秒ほどかかります)", waiting = true)
            }
    }
}
