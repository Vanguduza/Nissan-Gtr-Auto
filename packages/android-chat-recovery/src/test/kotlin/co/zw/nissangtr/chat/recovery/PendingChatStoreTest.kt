package co.zw.nissangtr.chat.recovery

import org.junit.Assert.*
import org.junit.Test

class PendingChatStoreTest {
    private val actor = "a0000000-0000-4000-8000-000000000001"
    private val peer = "a0000000-0000-4000-8000-000000000002"
    private val thread = "b0000000-0000-4000-8000-000000000001"

    @Test fun retryBindsExactBodyAndScope() {
        val store = MemoryPendingChatStore()
        val scope = ChatRetryScope(actor, thread)
        val attempt = store.prepare(scope, "Private synthetic message")
        assertEquals(attempt, store.prepare(scope, " Private synthetic message "))
        assertFalse(attempt.toString().contains("Private synthetic message"))
        assertNull(store.load(ChatRetryScope(peer, thread)))
        assertNull(store.load(ChatRetryScope(actor, peer)))
        assertTrue(runCatching { store.prepare(scope, "Different") }.exceptionOrNull() is PendingChatMismatch)
        assertTrue(runCatching { store.clear(scope, peer) }.isFailure)
        assertEquals(attempt, store.load(scope))
        store.clear(scope, attempt.requestId)
        assertNull(store.load(scope))
        assertNotEquals(attempt.requestId, store.prepare(scope, "Private synthetic message").requestId)
    }

    @Test fun malformedMetadataAndScopeAreRejected() {
        assertTrue(runCatching { PendingChatAttempt("bad", "a".repeat(64)) }.isFailure)
        assertTrue(runCatching { PendingChatAttempt(actor, "bad") }.isFailure)
        assertTrue(runCatching { ChatRetryScope("bad", thread).canonical() }.isFailure)
        assertNotEquals(PendingChatAttempt.create("test", actor).fingerprint, PendingChatAttempt.create("test", peer).fingerprint)
    }
}
