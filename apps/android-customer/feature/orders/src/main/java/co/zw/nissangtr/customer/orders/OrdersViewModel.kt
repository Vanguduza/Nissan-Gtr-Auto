package co.zw.nissangtr.customer.orders

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import co.zw.nissangtr.customer.rpc.CustomerOrder
import co.zw.nissangtr.customer.rpc.CustomerCaseKind
import co.zw.nissangtr.customer.rpc.CustomerCaseSummary
import kotlinx.coroutines.CancellationException
import co.zw.nissangtr.customer.rpc.DeliveryCode
import co.zw.nissangtr.customer.rpc.InvoiceSummary
import co.zw.nissangtr.customer.rpc.RpcClient
import co.zw.nissangtr.customer.rpc.RpcNames
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class OrdersUiState(
    val invoices: List<InvoiceSummary> = emptyList(),
    val selected: CustomerOrder? = null,
    /** Code for the selected order's delivery, when it is on the way. */
    val deliveryCode: DeliveryCode? = null,
    val busy: Boolean = false,
    val message: String? = null,
    val error: String? = null,
    val caseActor: String? = null,
    val caseKind: CustomerCaseKind? = null,
    val cases: List<CustomerCaseSummary> = emptyList(),
    val casesBusy: Boolean = false,
    val casesError: String? = null,
    val casesHasMore: Boolean = false,
)

class OrdersViewModel(
    private val rpc: RpcClient,
) : ViewModel() {
    private val _state = MutableStateFlow(OrdersUiState())
    val state: StateFlow<OrdersUiState> = _state.asStateFlow()

    init {
        refresh()
    }

    fun refresh() {
        viewModelScope.launch {
            _state.update { it.copy(busy = true, error = null) }
            try {
                val list = rpc.listOwnInvoices()
                _state.update { it.copy(busy = false, invoices = list) }
            } catch (e: Exception) {
                _state.update { it.copy(busy = false, error = e.message ?: "list failed") }
            }
        }
    }

    fun loadOrder(invoiceId: String) {
        viewModelScope.launch {
            _state.update { it.copy(busy = true, error = null, message = null) }
            try {
                val order = rpc.getCustomerOrder(invoiceId)
                val code = order.activeDeliveryJobId?.let { job ->
                    runCatching { rpc.getMyDeliveryCodes() }.getOrDefault(emptyList()).firstOrNull { it.deliveryJobId == job }
                }
                _state.update {
                    it.copy(
                        busy = false,
                        selected = order,
                        deliveryCode = code,
                        message = "${RpcNames.GET_CUSTOMER_ORDER} → ${order.documentNumber ?: order.invoiceId}",
                    )
                }
            } catch (e: Exception) {
                _state.update { it.copy(busy = false, error = e.message ?: "get order failed") }
            }
        }
    }

    fun cancelUnpaidOrder(orderId: String) {
        if (_state.value.busy) return
        viewModelScope.launch {
            _state.update { it.copy(busy = true, error = null, message = null) }
            try {
                rpc.cancelCustomerCommerceOrder(orderId)
                val list = runCatching { rpc.listOwnInvoices() }.getOrDefault(_state.value.invoices)
                val updatedSelected = runCatching { rpc.getCustomerOrder(orderId) }.getOrNull()
                    ?: _state.value.selected?.takeIf { it.invoiceId == orderId }?.copy(status = "cancelled")
                _state.update {
                    it.copy(
                        busy = false,
                        invoices = list,
                        selected = updatedSelected,
                        deliveryCode = if (updatedSelected?.status?.lowercase() == "cancelled") null else it.deliveryCode,
                        message = "Unpaid order cancelled.",
                    )
                }
            } catch (e: Exception) {
                _state.update { it.copy(busy = false, error = e.message ?: "cancel order failed") }
            }
        }
    }

    fun loadCases(kind: CustomerCaseKind, more: Boolean = false) {
        val actor = rpc.currentUserId()
        val previous = _state.value
        if (actor == null || previous.casesBusy) return
        val prior = if (more && previous.caseActor == actor && previous.caseKind == kind && previous.casesHasMore) {
            previous.cases
        } else emptyList()
        if (more && prior.isEmpty()) return
        _state.update { it.copy(caseActor = actor, caseKind = kind, cases = prior, casesBusy = true,
            casesError = null, casesHasMore = false) }
        viewModelScope.launch {
            try {
                val page = rpc.listCustomerCases(kind, prior.lastOrNull(), 25)
                if (rpc.currentUserId() != actor) {
                    _state.update { it.copy(caseActor = null, caseKind = null, cases = emptyList(),
                        casesBusy = false, casesHasMore = false) }
                    return@launch
                }
                val combined = prior + page
                check(combined.map { it.id.lowercase() }.distinct().size == combined.size)
                _state.update { it.copy(cases = combined, casesBusy = false, casesHasMore = page.size == 25) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                _state.update {
                    if (rpc.currentUserId() != actor) it.copy(caseActor = null, caseKind = null,
                        cases = emptyList(), casesBusy = false, casesHasMore = false)
                    else it.copy(casesBusy = false, casesError = "Case history unavailable. Try refreshing.",
                        casesHasMore = prior.isNotEmpty())
                }
            }
        }
    }

    companion object {
        fun factory(rpc: RpcClient): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T =
                    OrdersViewModel(rpc) as T
            }
    }
}
