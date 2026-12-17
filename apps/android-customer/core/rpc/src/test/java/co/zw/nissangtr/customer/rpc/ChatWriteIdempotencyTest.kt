package co.zw.nissangtr.customer.rpc

import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatWriteIdempotencyTest {
    @Test fun retryKeepsOneMessageAndRejectsChangedBody() = runBlocking {
        val rpc = FakeRpcClient()
        val thread = rpc.startChatThread(StartChatThreadInput(kind = ChatThreadKind.SUPPORT))
        val request = UUID.randomUUID().toString()
        val first = rpc.postChatMessage(thread, "Hello", request)
        assertEquals(first, rpc.postChatMessage(thread, " Hello ", request))
        assertEquals(1, rpc.listChatMessages(thread).count { it.id == first })
        assertEquals(first, rpc.chatWriteStatus(thread, request))
        assertEquals(null, rpc.chatWriteStatus(thread, UUID.randomUUID().toString()))
        assertEquals(null, rpc.chatWriteStatus(UUID.randomUUID().toString(), request))
        assertEquals(1, rpc.listChatMessages(thread).count { it.id == first })
        assertTrue(runCatching { rpc.postChatMessage(thread, "Different", request) }.isFailure)
    }
}
