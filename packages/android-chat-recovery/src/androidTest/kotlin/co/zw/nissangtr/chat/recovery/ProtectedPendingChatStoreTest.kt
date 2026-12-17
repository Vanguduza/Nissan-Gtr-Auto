package co.zw.nissangtr.chat.recovery

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.io.File
import java.security.MessageDigest
import java.util.UUID
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ProtectedPendingChatStoreTest {
    private fun filename(context: Context, scope: ChatRetryScope): File {
        val name = MessageDigest.getInstance("SHA-256")
            .digest((scope.actor + ":" + scope.thread).toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it.toInt() and 255) }
        return File(context.noBackupFilesDir, "gtr-chat-pending-v1/" + name + ".bin")
    }

    @Test fun deviceKeyPersistsAcrossStoreInstancesAndRejectsCrossScopeCiphertext() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val scope = ChatRetryScope(UUID.randomUUID().toString(), UUID.randomUUID().toString())
        val peer = scope.copy(actor = UUID.randomUUID().toString())
        val store = ProtectedPendingChatStore(context)
        val body = "Synthetic protected chat retry"
        val attempt = store.prepare(scope, body)
        val file = filename(context, scope)
        val peerFile = filename(context, peer)
        try {
            val reopened = ProtectedPendingChatStore(context)
            assertEquals(attempt, reopened.load(scope))
            assertEquals(attempt, reopened.prepare(scope, body))
            val ciphertext = file.readBytes().toString(Charsets.ISO_8859_1)
            assertFalse(ciphertext.contains(body))
            assertFalse(ciphertext.contains(attempt.requestId))
            assertFalse(ciphertext.contains(attempt.fingerprint))
            assertNull(reopened.load(peer))
            file.copyTo(peerFile)
            assertTrue(runCatching { reopened.load(peer) }.isFailure)
            assertTrue(runCatching { reopened.clear(scope, UUID.randomUUID().toString()) }.isFailure)
            reopened.clear(scope, attempt.requestId)
            assertNull(reopened.load(scope))
            assertFalse(file.exists())
        } finally {
            peerFile.delete()
            runCatching { store.clear(scope, attempt.requestId) }
        }
    }
}
