package co.zw.nissangtr.customer.chat

import android.content.Context
import androidx.lifecycle.ViewModel
import co.zw.nissangtr.chat.recovery.ChatRetryScope
import co.zw.nissangtr.chat.recovery.MemoryPendingChatStore
import co.zw.nissangtr.chat.recovery.PendingChatMismatch
import co.zw.nissangtr.chat.recovery.PendingChatStore
import co.zw.nissangtr.chat.recovery.ProtectedPendingChatStore
import co.zw.nissangtr.chat.recovery.prepare
import co.zw.nissangtr.customer.rpc.FakeRpcClient
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import co.zw.nissangtr.customer.rpc.ChatMessage
import co.zw.nissangtr.customer.rpc.ChatThread
import co.zw.nissangtr.customer.rpc.ChatThreadKind
import co.zw.nissangtr.customer.rpc.ChatThreadStatus
import co.zw.nissangtr.customer.rpc.RpcClient
import co.zw.nissangtr.customer.rpc.StartChatThreadInput
import co.zw.nissangtr.customer.rpc.WhatsAppCustomerLink
import co.zw.nissangtr.customer.rpc.WhatsAppHistoryMessage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * Poll interval for open thread messages.
 *
 * Gap: supabase-kt client installs Auth + Postgrest only — no realtime-kt —
 * so we poll instead of postgres_changes (web uses Realtime INSERT).
 */
private const val POLL_MS = 3_000L

enum class WhatsAppLinkAction { Start, Check, Confirm, Remove }

data class ChatUiState(
    val threads: List<ChatThread> = emptyList(),
    val selectedId: String? = null,
    val messages: List<ChatMessage> = emptyList(),
    val unread: Int = 0,
    val whatsappLink: WhatsAppCustomerLink? = null,
    val whatsappLinkAvailable: Boolean = false,
    val whatsappChallenge: String? = null,
    val whatsappLinkBusy: Boolean = false,
    val whatsappMessages: List<WhatsAppHistoryMessage>? = null,
    val whatsappLoading: Boolean = false,
    val kind: ChatThreadKind = ChatThreadKind.SUPPORT,
    val subject: String = "",
    val firstBody: String = "",
    val draft: String = "",
    val busy: Boolean = false,
    val sendBusy: Boolean = false,
    val retryReady: Boolean = false,
    val hasPendingWrite: Boolean = false,
    val message: String? = null,
    val error: String? = null,
    /** True while poll loop is active for the selected thread. */
    val polling: Boolean = false,
) {
    val whatsappLinked: Boolean
        get() = whatsappLink?.state == "linked"

    val selected: ChatThread?
        get() = threads.find { it.id == selectedId }

    val threadClosed: Boolean
        get() = selected?.status == ChatThreadStatus.CLOSED
}

class ChatViewModel(
    private val rpc: RpcClient,
    private val pendingStore: PendingChatStore,
) : ViewModel() {
    private val _state = MutableStateFlow(ChatUiState())
    val state: StateFlow<ChatUiState> = _state.asStateFlow()

    private var pollJob: Job? = null
    private var selectionRevision = 0L
    private var retryScope: ChatRetryScope? = null
    private var whatsappLinkRevision = 0

    init {
        refreshThreads()
    }

    fun onKindChange(kind: ChatThreadKind) {
        _state.update { it.copy(kind = kind) }
    }

    fun onSubjectChange(value: String) {
        _state.update { it.copy(subject = value.take(200)) }
    }

    fun onFirstBodyChange(value: String) {
        _state.update { it.copy(firstBody = value.take(4000)) }
    }

    fun onDraftChange(value: String) {
        _state.update { it.copy(draft = value.take(4000)) }
    }

    fun refreshThreads() {
        viewModelScope.launch {
            _state.update { it.copy(busy = true, error = null) }
            try {
                val list = rpc.listChatThreads()
                val unread = runCatching { rpc.chatUnreadCount(null) }.getOrDefault(0)
                _state.update {
                    it.copy(busy = false, threads = list, unread = unread)
                }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                _state.update { it.copy(busy = false, error = e.message ?: "list threads failed") }
            }
            refreshWhatsAppLink(passive = true)
        }
    }

    private suspend fun refreshWhatsAppLink(passive: Boolean = false) {
        val linkRevision = whatsappLinkRevision
        val link = try {
            rpc.whatsappCustomerLink()
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            null
        }
        val available = try {
            rpc.canStartWhatsAppLink()
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            false
        }
        _state.update { current ->
            if (linkRevision != whatsappLinkRevision || (passive && current.whatsappLinkBusy)) return@update current
            current.copy(
                whatsappLink = link,
                whatsappLinkAvailable = available,
                whatsappChallenge = current.whatsappChallenge.takeIf { link?.state == "awaiting_whatsapp" },
                whatsappMessages = current.whatsappMessages.takeIf { link?.state == "linked" },
            )
        }
    }

    fun updateWhatsAppLink(action: WhatsAppLinkAction) {
        if (_state.value.whatsappLoading || _state.value.whatsappLinkBusy) return
        whatsappLinkRevision += 1
        _state.update { it.copy(whatsappLinkBusy = true, error = null) }
        viewModelScope.launch {
            try {
                when (action) {
                    WhatsAppLinkAction.Start -> {
                        val code = rpc.startWhatsAppLink()
                        _state.update { it.copy(whatsappChallenge = code, error = if (code == null) "A WhatsApp link code is unavailable." else null) }
                    }
                    WhatsAppLinkAction.Check -> Unit
                    WhatsAppLinkAction.Confirm -> {
                        val expiry = _state.value.whatsappLink?.expiresAt
                        if (expiry == null || !rpc.confirmWhatsAppLink(expiry)) {
                            _state.update { it.copy(error = "This WhatsApp link could not be confirmed.") }
                        }
                    }
                    WhatsAppLinkAction.Remove -> {
                        if (!rpc.revokeWhatsAppLink()) {
                            _state.update { it.copy(error = "The WhatsApp link could not be removed.") }
                        }
                    }
                }
                refreshWhatsAppLink()
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                _state.update { it.copy(error = "WhatsApp linking is unavailable.") }
            } finally {
                _state.update { it.copy(whatsappLinkBusy = false) }
            }
        }
    }

    fun loadWhatsAppHistory() {
        if (_state.value.whatsappLoading || _state.value.whatsappLinkBusy || !_state.value.whatsappLinked) return
        viewModelScope.launch {
            _state.update { it.copy(whatsappLoading = true, error = null) }
            try {
                refreshWhatsAppLink()
                if (_state.value.whatsappLinked) {
                    val messages = rpc.listVerifiedWhatsAppMessages().asReversed()
                    _state.update { it.copy(whatsappMessages = if (it.whatsappLinked) messages else null) }
                }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                _state.update { it.copy(whatsappMessages = null, error = "Recent WhatsApp messages are unavailable.") }
            } finally {
                _state.update { it.copy(whatsappLoading = false) }
            }
        }
    }

    fun openThread(threadId: String) {
        val revision = ++selectionRevision
        val changed = _state.value.selectedId != threadId
        retryScope = null
        val scope = rpc.currentUserId()?.let { ChatRetryScope(it, threadId) }
        stopPolling()
        viewModelScope.launch {
            _state.update {
                it.copy(
                    selectedId = threadId,
                    messages = if (changed) emptyList() else it.messages,
                    draft = if (changed) "" else it.draft,
                    busy = true,
                    retryReady = false,
                    hasPendingWrite = false,
                    error = null,
                    message = null,
                )
            }
            try {
                if (scope != null) {
                    try {
                        val attempt = withContext(Dispatchers.IO) { pendingStore.load(scope) }
                        if (selectionRevision != revision || rpc.currentUserId() != scope.actor) return@launch
                        retryScope = scope
                        _state.update { it.copy(retryReady = true, hasPendingWrite = attempt != null) }
                    } catch (e: Exception) {
                        if (e is CancellationException) throw e
                        if (selectionRevision == revision) _state.update { it.copy(error = "Protected retry information unavailable. Reopen the thread.") }
                    }
                }
                val msgs = rpc.listChatMessages(threadId)
                runCatching { rpc.markChatThreadRead(threadId) }
                val unread = runCatching { rpc.chatUnreadCount(null) }.getOrDefault(0)
                if (selectionRevision != revision) return@launch
                _state.update {
                    it.copy(
                        busy = false,
                        messages = msgs,
                        unread = unread,
                    )
                }
                startPolling(threadId)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (selectionRevision != revision) return@launch
                stopPolling()
                _state.update { it.copy(busy = false, error = e.message ?: "open thread failed") }
            }
        }
    }

    fun clearSelection() {
        selectionRevision++
        retryScope = null
        stopPolling()
        _state.update {
            it.copy(selectedId = null, messages = emptyList(), draft = "", polling = false, retryReady = false, hasPendingWrite = false)
        }
    }

    fun startThread() {
        viewModelScope.launch {
            val s = _state.value
            _state.update { it.copy(busy = true, error = null, message = null) }
            try {
                val id = rpc.startChatThread(
                    StartChatThreadInput(
                        kind = s.kind,
                        subject = s.subject.trim().ifEmpty { null },
                        body = s.firstBody.trim().ifEmpty { null },
                    ),
                )
                _state.update {
                    it.copy(
                        busy = false,
                        firstBody = "",
                        message = "Started thread $id",
                    )
                }
                refreshThreads()
                openThread(id)
            } catch (e: Exception) {
                _state.update { it.copy(busy = false, error = e.message ?: "start failed") }
            }
        }
    }

    private fun currentRetryScope(): ChatRetryScope? = retryScope?.takeIf {
        _state.value.retryReady && _state.value.selectedId == it.thread && rpc.currentUserId() == it.actor
    }

    fun sendMessage() {
        val scope = currentRetryScope() ?: return
        val body = _state.value.draft.trim()
        if (body.isEmpty() || _state.value.threadClosed || _state.value.sendBusy) return
        val revision = selectionRevision
        _state.update { it.copy(sendBusy = true, error = null, message = null) }
        viewModelScope.launch {
            try {
                val attempt = withContext(Dispatchers.IO) { pendingStore.prepare(scope, body) }
                if (selectionRevision != revision || currentRetryScope() != scope) return@launch
                _state.update { it.copy(hasPendingWrite = true) }
                rpc.postChatMessage(scope.thread, body, attempt.requestId)
                withContext(Dispatchers.IO) { pendingStore.clear(scope, attempt.requestId) }
                if (selectionRevision == revision && currentRetryScope() == scope) {
                    _state.update { it.copy(hasPendingWrite = false, draft = if (it.draft.trim() == body) "" else it.draft, message = "Message confirmed.") }
                    val msgs = rpc.listChatMessages(scope.thread)
                    if (selectionRevision == revision && currentRetryScope() == scope) _state.update { it.copy(messages = msgs) }
                }
                refreshThreads()
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (selectionRevision == revision && currentRetryScope() == scope) {
                    _state.update { it.copy(error = if (e is PendingChatMismatch) "This differs from the previous unconfirmed message. Check status or forget the retry." else "Message status unavailable. Reopen the thread to recover the retry.") }
                }
            } finally {
                _state.update { it.copy(sendBusy = false) }
            }
        }
    }

    fun checkPendingWrite() = resolvePendingWrite(forget = false)

    fun forgetPendingWrite() = resolvePendingWrite(forget = true)

    private fun resolvePendingWrite(forget: Boolean) {
        val scope = currentRetryScope() ?: return
        if (_state.value.sendBusy || !_state.value.hasPendingWrite) return
        val revision = selectionRevision
        _state.update { it.copy(sendBusy = true, error = null, message = null) }
        viewModelScope.launch {
            try {
                val attempt = withContext(Dispatchers.IO) { pendingStore.load(scope) }
                if (selectionRevision != revision || currentRetryScope() != scope) return@launch
                if (attempt == null) {
                    _state.update { it.copy(hasPendingWrite = false) }
                    return@launch
                }
                if (!forget && rpc.chatWriteStatus(scope.thread, attempt.requestId) == null) {
                    if (selectionRevision == revision && currentRetryScope() == scope)
                        _state.update { it.copy(message = "No committed message confirmed. Retry the exact original message.") }
                    return@launch
                }
                withContext(Dispatchers.IO) { pendingStore.clear(scope, attempt.requestId) }
                if (selectionRevision == revision && currentRetryScope() == scope) {
                    _state.update { it.copy(hasPendingWrite = false, draft = if (forget) it.draft else "",
                        message = if (forget) "Retry information forgotten; no message was cancelled." else "Previous message confirmed.") }
                    if (!forget) {
                        val msgs = rpc.listChatMessages(scope.thread)
                        if (selectionRevision == revision && currentRetryScope() == scope) _state.update { it.copy(messages = msgs) }
                    }
                }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (selectionRevision == revision && currentRetryScope() == scope)
                    _state.update { it.copy(error = "Unable to resolve the previous send. Reopen the thread.") }
            } finally {
                _state.update { it.copy(sendBusy = false) }
            }
        }
    }

    private fun startPolling(threadId: String) {
        stopPolling()
        val revision = selectionRevision
        pollJob = viewModelScope.launch {
            _state.update { it.copy(polling = true) }
            while (isActive) {
                delay(POLL_MS)
                if (_state.value.selectedId != threadId) break
                try {
                    val msgs = rpc.listChatMessages(threadId)
                    val prev = _state.value.messages
                    if (msgs.size != prev.size || msgs.lastOrNull()?.id != prev.lastOrNull()?.id) {
                        runCatching { rpc.markChatThreadRead(threadId) }
                        val unread = runCatching { rpc.chatUnreadCount(null) }.getOrDefault(0)
                        if (selectionRevision != revision) break
                        _state.update { it.copy(messages = msgs, unread = unread) }
                        val list = rpc.listChatThreads()
                        _state.update { it.copy(threads = list) }
                    }
                } catch (_: Exception) {
                    // Keep last good state; next tick retries.
                }
            }
            _state.update { it.copy(polling = false) }
        }
    }

    private fun stopPolling() {
        pollJob?.cancel()
        pollJob = null
    }

    override fun onCleared() {
        stopPolling()
        super.onCleared()
    }

    companion object {
        fun factory(rpc: RpcClient, context: Context): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T =
                    ChatViewModel(rpc, if (rpc is FakeRpcClient) MemoryPendingChatStore() else ProtectedPendingChatStore(context)) as T
            }
    }
}
