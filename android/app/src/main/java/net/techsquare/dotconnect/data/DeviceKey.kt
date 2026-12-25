package net.techsquare.dotconnect.data

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.GeneralSecurityException
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/** Rex への投入依頼に署名する、この端末だけの鍵。 */
class DeviceKey(val publicKey: ByteArray, private val privateKey: PrivateKey) {
    /** ECDSA P-256 / SHA-256、DER 形式。 */
    fun sign(message: ByteArray): ByteArray =
        Signature.getInstance("SHA256withECDSA").run {
            initSign(privateKey)
            update(message)
            sign()
        }

    // 秘密鍵は Android Keystore の中で作り、取り出せない。アプリのデータを
    // 写しても、Google アカウントに入れても、他の端末からは署名できない。
    companion object {
        private const val PROVIDER = "AndroidKeyStore"
        private const val ALIAS = "dot-connect-dispatch"

        private fun keyStore() = KeyStore.getInstance(PROVIDER).apply { load(null) }

        /** 登録していなければ null。 */
        fun load(): DeviceKey? = try {
            val store = keyStore()
            val certificate = store.getCertificate(ALIAS)
            val key = store.getKey(ALIAS, null) as? PrivateKey
            if (certificate == null || key == null) null else DeviceKey(certificate.publicKey.encoded, key)
        } catch (_: GeneralSecurityException) {
            null
        }

        fun create(): DeviceKey {
            val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .build()
            val pair = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, PROVIDER).apply { initialize(spec) }.generateKeyPair()
            return DeviceKey(pair.public.encoded, pair.private)
        }

        fun delete() {
            try {
                keyStore().deleteEntry(ALIAS)
            } catch (_: GeneralSecurityException) {
            }
        }
    }
}
