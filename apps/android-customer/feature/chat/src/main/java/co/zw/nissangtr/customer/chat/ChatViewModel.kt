package co.zw.nissangtr.customer.chat

import androidx.lifecycle.ViewModel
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
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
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
) : ViewModel() {
    private val _state = MutableStateFlow(ChatUiState())
    val state: StateFlow<ChatUiState> = _state.asStateFlow()

    private var pollJob: Job? = null
    private var selectionRevision = 0L
    private var pendingWrite: Triple<String, String, String>? = null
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
        if (changed) pendingWrite = null
        stopPolling()
        viewModelScope.launch {
            _state.update {
                it.copy(
                    selectedId = threadId,
                    messages = if (changed) emptyList() else it.messages,
                    draft = if (changed) "" else it.draft,
                    busy = true,
                    error = null,
                    message = null,
                )
            }
            try {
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
        pendingWrite = null
        stopPolling()
        _state.update {
            it.copy(selectedId = null, messages = emptyList(), draft = "", polling = false)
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

    fun sendMessage() {
        val threadId = _state.value.selectedId ?: return
        val body = _state.value.draft.trim()
        if (body.isEmpty() || _state.value.threadClosed || _state.value.sendBusy) return
        val revision = selectionRevision
        val attempt = pendingWrite?.takeIf { it.first == threadId && it.second == body }
            ?: Triple(threadId, body, UUID.randomUUID().toString())
        pendingWrite = attempt
        _state.update { it.copy(sendBusy = true, error = null) }
        viewModelScope.launch {
            try {
                rpc.postChatMessage(threadId, body, attempt.third)
                if (selectionRevision == revision) {
                    pendingWrite = null
                    _state.update { it.copy(draft = if (it.draft.trim() == body) "" else it.draft) }
                    val msgs = rpc.listChatMessages(threadId)
                    if (selectionRevision == revision) _state.update { it.copy(messages = msgs) }
                }
                refreshThreads()
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (selectionRevision == revision) _state.update { it.copy(error = e.message ?: "send failed") }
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
        fun factory(rpc: RpcClient): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T =
                    ChatViewModel(rpc) as T
            }
    }
}
