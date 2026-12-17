package co.zw.nissangtr.chat.recovery

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.io.FileNotFoundException
import java.security.KeyStore
import java.security.MessageDigest
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private fun sha256(value: String): String = MessageDigest.getInstance("SHA-256")
    .digest(value.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it.toInt() and 255) }

private fun canonicalUuid(value: String): String = UUID.fromString(value).toString().also {
    require(it.equals(value, ignoreCase = true)) { "Invalid UUID" }
}

data class PendingChatAttempt(val requestId: String, val fingerprint: String) {
    init {
        canonicalUuid(requestId)
        require(fingerprint.matches(Regex("[0-9a-f]{64}")))
    }

    fun matches(body: String): Boolean = fingerprint == fingerprintFor(requestId, body)

    companion object {
        fun create(body: String, requestId: String = UUID.randomUUID().toString()): PendingChatAttempt =
            PendingChatAttempt(canonicalUuid(requestId), fingerprintFor(requestId, body))
        private fun fingerprintFor(requestId: String, body: String): String =
            sha256(canonicalUuid(requestId) + "\u0000" + body.trim())
    }
}

data class ChatRetryScope(val actor: String, val thread: String) {
    internal fun canonical(): String = canonicalUuid(actor) + ":" + canonicalUuid(thread)
}

interface PendingChatStore {
    fun load(scope: ChatRetryScope): PendingChatAttempt?
    fun save(scope: ChatRetryScope, attempt: PendingChatAttempt)
    fun clear(scope: ChatRetryScope, requestId: String)
}

class PendingChatMismatch : IllegalStateException("This differs from your previous unconfirmed message.")

fun PendingChatStore.prepare(scope: ChatRetryScope, body: String): PendingChatAttempt {
    val previous = load(scope)
    if (previous != null) {
        if (!previous.matches(body)) throw PendingChatMismatch()
        return previous
    }
    return PendingChatAttempt.create(body).also { save(scope, it) }
}

/** Demo fixture only. Never used as a fallback for a live protected store. */
class MemoryPendingChatStore : PendingChatStore {
    private val entries = mutableMapOf<ChatRetryScope, PendingChatAttempt>()
    @Synchronized override fun load(scope: ChatRetryScope) = entries[scope]
    @Synchronized override fun save(scope: ChatRetryScope, attempt: PendingChatAttempt) {
        check(entries[scope] == null || entries[scope] == attempt)
        entries[scope] = attempt
    }
    @Synchronized override fun clear(scope: ChatRetryScope, requestId: String) {
        check(entries[scope] == null || entries[scope]?.requestId == requestId)
        entries.remove(scope)
    }
}

/** Device-only, account/thread-bound metadata. No plaintext message is stored. */
class ProtectedPendingChatStore(context: Context) : PendingChatStore {
    private val directory = File(context.applicationContext.noBackupFilesDir, "gtr-chat-pending-v1")

    private fun file(scope: ChatRetryScope): AtomicFile =
        AtomicFile(File(directory, sha256(scope.canonical()) + ".bin"))

    private fun key(create: Boolean): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        check(create) { "Protected retry key unavailable" }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(
                KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            ).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true).setKeySize(256).build())
            generateKey()
        }
    }

    private fun read(scope: ChatRetryScope): PendingChatAttempt? {
        val atomic = file(scope)
        val bytes = try {
            atomic.openRead().use { input ->
                val buffer = ByteArray(1025)
                var count = 0
                while (count < buffer.size) {
                    val n = input.read(buffer, count, buffer.size - count)
                    if (n <= 0) break
                    count += n
                }
                buffer.copyOf(count)
            }
        } catch (e: FileNotFoundException) {
            if (atomic.baseFile.exists() || File(atomic.baseFile.path + ".bak").exists()) throw e
            return null
        }
        check(bytes.size in 30..1024 && bytes[0] == 1.toByte()) { "Invalid retry record" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(create = false), GCMParameterSpec(128, bytes.copyOfRange(1, 13)))
        cipher.updateAAD(scope.canonical().toByteArray(Charsets.UTF_8))
        val payload = cipher.doFinal(bytes.copyOfRange(13, bytes.size)).toString(Charsets.UTF_8).split("\n")
        check(payload.size == 2) { "Invalid retry record" }
        return PendingChatAttempt(payload[0], payload[1])
    }

    override fun load(scope: ChatRetryScope): PendingChatAttempt? = synchronized(lock) { read(scope) }

    override fun save(scope: ChatRetryScope, attempt: PendingChatAttempt) = synchronized(lock) {
        val old = read(scope)
        if (old == attempt) return@synchronized
        check(old == null) { "Another retry is pending" }
        check(directory.isDirectory || directory.mkdirs()) { "Protected retry storage unavailable" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(create = true))
        check(cipher.iv.size == 12)
        cipher.updateAAD(scope.canonical().toByteArray(Charsets.UTF_8))
        val payload = (attempt.requestId + "\n" + attempt.fingerprint).toByteArray(Charsets.UTF_8)
        val bytes = byteArrayOf(1) + cipher.iv + cipher.doFinal(payload)
        val atomic = file(scope)
        val stream = atomic.startWrite()
        try {
            stream.write(bytes)
            atomic.finishWrite(stream)
        } catch (e: Exception) {
            atomic.failWrite(stream)
            throw e
        }
        check(read(scope) == attempt) { "Protected retry write not verified" }
    }

    override fun clear(scope: ChatRetryScope, requestId: String) = synchronized(lock) {
        val old = read(scope) ?: return@synchronized
        check(old.requestId == requestId) { "Another retry is pending" }
        val atomic = file(scope)
        atomic.delete()
        check(!atomic.baseFile.exists() && !File(atomic.baseFile.path + ".bak").exists()
            && !File(atomic.baseFile.path + ".new").exists()) { "Protected retry deletion failed" }
    }

    companion object {
        private const val KEY_ALIAS = "gtr.chat.pending.v1"
        private val lock = Any()
    }
}
