package co.zw.nissangtr.customer.pay

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import co.zw.nissangtr.customer.rpc.ContipayMethod
import co.zw.nissangtr.customer.rpc.InvoiceSummary
import co.zw.nissangtr.customer.rpc.PaynowMethod
import co.zw.nissangtr.customer.rpc.RpcClient
import co.zw.nissangtr.customer.rpc.RpcNames
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class PayUiState(
    val invoices: List<InvoiceSummary> = emptyList(),
    val invoiceId: String = "",
    val ecocashMsisdn: String = "",
    val paynowAmount: String = "",
    val paynowCheckoutUrl: String? = null,
    val lastIntentId: String? = null,
    val lastProvider: String? = null,
    val busy: Boolean = false,
    val message: String? = null,
    val error: String? = null,
)

class PayIntentViewModel(
    private val rpc: RpcClient,
) : ViewModel() {
    private val _state = MutableStateFlow(PayUiState())
    val state: StateFlow<PayUiState> = _state.asStateFlow()

    init {
        refresh()
    }

    fun onInvoiceIdChange(v: String) = _state.update { it.copy(invoiceId = v, error = null) }

    fun onPaynowAmountChange(v: String) = _state.update { it.copy(paynowAmount = v, paynowCheckoutUrl = null, error = null) }

    fun onEcocashMsisdnChange(v: String) = _state.update { it.copy(ecocashMsisdn = v, error = null) }

    fun selectInvoice(id: String) = _state.update { it.copy(invoiceId = id, paynowAmount = "", paynowCheckoutUrl = null, error = null) }

    fun refresh() {
        viewModelScope.launch {
            _state.update { it.copy(busy = true, error = null) }
            try {
                val list = rpc.listOwnInvoices()
                val firstOpen = list.firstOrNull { it.total > it.amountPaid }
                _state.update {
                    it.copy(
                        busy = false,
                        invoices = list,
                        invoiceId = it.invoiceId.ifBlank { firstOpen?.id.orEmpty() },
                    )
                }
            } catch (e: Exception) {
                _state.update { it.copy(busy = false, error = e.message ?: "list failed") }
            }
        }
    }

    fun createContipay() {
        val invoiceId = _state.value.invoiceId.trim()
        if (invoiceId.isEmpty()) {
            _state.update { it.copy(error = "Invoice UUID required") }
            return
        }
        viewModelScope.launch {
            _state.update { it.copy(busy = true, error = null, message = null) }
            try {
                val result = rpc.createCustomerContipayIntent(
                    salesInvoiceId = invoiceId,
                    method = ContipayMethod.ECOCASH,
                    metadataJson = """{"channel":"storefront","sales_invoice_id":"$invoiceId"}""",
                )
                _state.update {
                    it.copy(
                        busy = false,
                        lastIntentId = result.intentId,
                        lastProvider = result.provider,
                        message = "${RpcNames.CREATE_CUSTOMER_CONTIPAY_INTENT} → ${result.intentId}",
                    )
                }
            } catch (e: Exception) {
                _state.update { it.copy(busy = false, error = e.message ?: "contipay failed") }
            }
        }
    }

    fun createPaynow() {
        val invoiceId = _state.value.invoiceId.trim()
        if (invoiceId.isEmpty()) {
            _state.update { it.copy(error = "Invoice UUID required") }
            return
        }
        val entered = _state.value.paynowAmount.trim()
        val amount = entered.takeIf { it.isNotEmpty() }?.toDoubleOrNull()
        val invoice = _state.value.invoices.find { it.id == invoiceId }
        if (entered.isNotEmpty() && (amount == null || !amount.isFinite() || amount <= 0 || (invoice != null && amount > invoice.total-invoice.amountPaid))) {
            _state.update { it.copy(error = "Enter a valid amount up to the invoice balance") }
            return
        }
        viewModelScope.launch {
            _state.update { it.copy(busy = true, error = null, message = null, paynowCheckoutUrl = null) }
            try {
                val result = rpc.createCustomerPaynowIntent(
                    salesInvoiceId = invoiceId,
                    method = PaynowMethod.ECOCASH,
                    amount = amount,
                    metadataJson = """{"channel":"storefront","sales_invoice_id":"$invoiceId"}""",
                )
                _state.update {
                    it.copy(
                        busy = false,
                        lastIntentId = result.intentId,
                        lastProvider = result.provider,
                        paynowCheckoutUrl = result.checkoutUrl,
                        message = if (result.checkoutUrl != null) "Open Paynow to complete payment. Confirmation is pending." else "Payment checkout is unavailable; do not take this as confirmation.",
                    )
                }
            } catch (e: Exception) {
                _state.update { it.copy(busy = false, error = e.message ?: "paynow failed") }
            }
        }
    }

    fun createEcocash() {
        val invoiceId = _state.value.invoiceId.trim()
        val msisdn = _state.value.ecocashMsisdn.trim()
        if (invoiceId.isEmpty()) {
            _state.update { it.copy(error = "Invoice UUID required") }
            return
        }
        if (msisdn.isEmpty()) {
            _state.update { it.copy(error = "EcoCash number required (saved or other)") }
            return
        }
        viewModelScope.launch {
            _state.update { it.copy(busy = true, error = null, message = null) }
            try {
                val result = rpc.createCustomerEcocashIntent(
                    salesInvoiceId = invoiceId,
                    payerMsisdn = msisdn,
                    payerMode = "other",
                    metadataJson = """{"channel":"android_customer","sales_invoice_id":"$invoiceId"}""",
                )
                _state.update {
                    it.copy(
                        busy = false,
                        lastIntentId = result.intentId,
                        lastProvider = result.provider,
                        message = "${RpcNames.CREATE_CUSTOMER_ECOCASH_INTENT} → ${result.intentId} — approve PIN on EcoCash handset",
                    )
                }
            } catch (e: Exception) {
                _state.update { it.copy(busy = false, error = e.message ?: "ecocash failed") }
            }
        }
    }

    companion object {
        fun factory(rpc: RpcClient): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T =
                    PayIntentViewModel(rpc) as T
            }
    }
}
