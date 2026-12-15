package co.zw.nissangtr.management.chat

import android.content.Context
import androidx.lifecycle.ViewModel
import co.zw.nissangtr.chat.recovery.ChatRetryScope
import co.zw.nissangtr.chat.recovery.MemoryPendingChatStore
import co.zw.nissangtr.chat.recovery.PendingChatMismatch
import co.zw.nissangtr.chat.recovery.PendingChatStore
import co.zw.nissangtr.chat.recovery.ProtectedPendingChatStore
import co.zw.nissangtr.chat.recovery.prepare
import co.zw.nissangtr.management.rpc.FakeRpcClient
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import co.zw.nissangtr.management.rpc.ChatMessageSummary
import co.zw.nissangtr.management.rpc.ChatThreadSummary
import co.zw.nissangtr.management.rpc.RpcClient
import co.zw.nissangtr.management.rpc.StaffChatFilter
import co.zw.nissangtr.management.rpc.StaffWhatsAppQueue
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

data class ChatUiState(
    val filter: StaffChatFilter = StaffChatFilter.OPEN,
    val threads: List<ChatThreadSummary> = emptyList(),
    val selectedId: String? = null,
    val messages: List<ChatMessageSummary> = emptyList(),
    val draft: String = "",
    val unread: Int = 0,
    val whatsappQueue: StaffWhatsAppQueue? = null,
    val currentUserId: String? = null,
    val loading: Boolean = true,
    val busy: Boolean = false,
    val sendBusy: Boolean = false,
    val retryReady: Boolean = false,
    val hasPendingWrite: Boolean = false,
    val message: String? = null,
    val error: String? = null,
    /** Realtime not wired in supabase-kt client yet — poll refresh. */
    val pollNote: String = "Polling ~5s (Realtime not enabled in this client)",
)

/**
 * Staff inbox: open / mine / closed filters, claim, reply, close.
 * Prefer RPCs for mutations; list via PostgREST + RLS.
 */
class ChatViewModel(
    private val rpc: RpcClient,
    private val pendingStore: PendingChatStore,
) : ViewModel() {
    private val _state = MutableStateFlow(ChatUiState(currentUserId = rpc.currentUserId()))
    val state: StateFlow<ChatUiState> = _state.asStateFlow()

    private var pollJob: Job? = null
    private var selectionRevision = 0L
    private var retryScope: ChatRetryScope? = null

    init {
        refreshThreads()
        startPolling()
    }

    fun onFilterChange(filter: StaffChatFilter) {
        selectionRevision++
        retryScope = null
        _state.update {
            it.copy(
                filter = filter,
                selectedId = null,
                retryReady = false,
                hasPendingWrite = false,
                messages = emptyList(),
                draft = "",
                error = null,
            )
        }
        refreshThreads()
    }

    fun onDraftChange(v: String) =
        _state.update { it.copy(draft = v, error = null) }

    fun selectThread(threadId: String) {
        val revision = ++selectionRevision
        val changed = _state.value.selectedId != threadId
        retryScope = null
        val scope = rpc.currentUserId()?.let { ChatRetryScope(it, threadId) }
        viewModelScope.launch {
            _state.update { it.copy(selectedId = threadId, error = null, busy = true,
                retryReady = false, hasPendingWrite = false,
                messages = if (changed) emptyList() else it.messages,
                draft = if (changed) "" else it.draft) }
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
                val unread = runCatching { rpc.chatUnreadCount() }.getOrDefault(0)
                if (selectionRevision != revision) return@launch
                _state.update {
                    it.copy(
                        busy = false,
                        messages = msgs,
                        unread = unread,
                    )
                }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (selectionRevision != revision) return@launch
                _state.update {
                    it.copy(busy = false, error = e.message ?: "open thread failed")
                }
            }
        }
    }

    fun clearSelection() {
        selectionRevision++
        retryScope = null
        _state.update { it.copy(selectedId = null, messages = emptyList(), draft = "", retryReady = false, hasPendingWrite = false) }
    }

    fun refreshThreads() {
        viewModelScope.launch {
            val whatsappQueue = try {
                rpc.getStaffWhatsAppQueue()?.takeIf { it.configuredAccounts > 0 }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                null
            }
            _state.update { it.copy(whatsappQueue = whatsappQueue) }
        }
        viewModelScope.launch {
            val filter = _state.value.filter
            _state.update { it.copy(loading = true, error = null) }
            try {
                val threads = rpc.listStaffChatThreads(filter)
                val unread = runCatching { rpc.chatUnreadCount() }.getOrDefault(0)
                _state.update {
                    it.copy(
                        loading = false,
                        threads = threads,
                        unread = unread,
                        currentUserId = rpc.currentUserId(),
                    )
                }
            } catch (e: Exception) {
                _state.update {
                    it.copy(loading = false, error = e.message ?: "refresh failed")
                }
            }
        }
    }

    fun claim() {
        val threadId = _state.value.selectedId ?: return
        viewModelScope.launch {
            _state.update { it.copy(busy = true, error = null) }
            try {
                rpc.claimChatThread(threadId)
                _state.update {
                    it.copy(
                        busy = false,
                        filter = StaffChatFilter.MINE,
                        message = "Claimed",
                    )
                }
                refreshThreads()
                selectThread(threadId)
            } catch (e: Exception) {
                _state.update {
                    it.copy(busy = false, error = e.message ?: "claim failed")
                }
            }
        }
    }

    fun close() {
        val threadId = _state.value.selectedId ?: return
        viewModelScope.launch {
            _state.update { it.copy(busy = true, error = null) }
            try {
                rpc.closeChatThread(threadId)
                _state.update { it.copy(busy = false, message = "Closed") }
                refreshThreads()
                selectThread(threadId)
            } catch (e: Exception) {
                _state.update {
                    it.copy(busy = false, error = e.message ?: "close failed")
                }
            }
        }
    }

    private fun currentRetryScope(): ChatRetryScope? = retryScope?.takeIf {
        _state.value.retryReady && _state.value.selectedId == it.thread && rpc.currentUserId() == it.actor
    }

    fun send() {
        val scope = currentRetryScope() ?: return
        val body = _state.value.draft.trim()
        if (body.isEmpty() || _state.value.threads.find { it.id == scope.thread }?.status == "closed" || _state.value.sendBusy) return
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

    private fun startPolling() {
        pollJob?.cancel()
        pollJob = viewModelScope.launch {
            while (isActive) {
                delay(POLL_MS)
                val selected = _state.value.selectedId
                val revision = selectionRevision
                try {
                    val threads = rpc.listStaffChatThreads(_state.value.filter)
                    val unread = runCatching { rpc.chatUnreadCount() }.getOrDefault(0)
                    val messages = if (selected != null) {
                        rpc.listChatMessages(selected)
                    } else {
                        _state.value.messages
                    }
                    if (selected != null) {
                        runCatching { rpc.markChatThreadRead(selected) }
                    }
                    _state.update {
                        it.copy(
                            threads = threads,
                            unread = unread,
                            messages = if (selectionRevision == revision) messages else it.messages,
                            currentUserId = rpc.currentUserId(),
                        )
                    }
                } catch (_: Exception) {
                    // Keep last good state; surface next user action error.
                }
            }
        }
    }

    override fun onCleared() {
        pollJob?.cancel()
        super.onCleared()
    }

    companion object {
        private const val POLL_MS = 5_000L

        fun factory(rpc: RpcClient, context: Context): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T =
                    ChatViewModel(rpc, if (rpc is FakeRpcClient) MemoryPendingChatStore() else ProtectedPendingChatStore(context)) as T
            }
    }
}
