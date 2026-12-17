package co.zw.nissangtr.customer.rpc

import java.math.BigDecimal
import java.time.OffsetDateTime
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

enum class CustomerCaseKind(val rpcValue: String, val title: String) {
    RETURN("return", "Returns"),
    WARRANTY("warranty", "Warranty"),
}

@Serializable
data class CustomerCaseSummary(
    val id: String,
    val kind: String,
    val status: String,
    @SerialName("updated_at") val updatedAt: String,
    @SerialName("invoice_id") val invoiceId: String,
) {
    fun statusLabel(): String? = when (kind) {
        "return" -> when (status) {
            "requested" -> "Requested — awaiting staff review"
            "approved" -> "Approved — awaiting receipt"
            "rejected" -> "Rejected"
            "received" -> "Received"
            "refund_pending" -> "Refund pending"
            "completed" -> "Completed"
            "cancelled" -> "Cancelled"
            else -> null
        }
        "warranty" -> when (status) {
            "open" -> "Open — awaiting review"
            "approved" -> "Approved"
            "rejected" -> "Rejected"
            "closed" -> "Closed"
            else -> null
        }
        else -> null
    }
}

private val caseUuid = Regex("^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$")

internal fun validateCustomerCases(
    rows: List<CustomerCaseSummary>,
    kind: CustomerCaseKind,
    limit: Int,
): List<CustomerCaseSummary> {
    require(limit in 1..50 && rows.size <= limit)
    require(rows.map { it.id.lowercase() }.distinct().size == rows.size)
    require(rows.all {
        it.kind == kind.rpcValue && caseUuid.matches(it.id) && caseUuid.matches(it.invoiceId) &&
            it.statusLabel() != null && runCatching { OffsetDateTime.parse(it.updatedAt) }.isSuccess
    }) { "Case history response unavailable" }
    return rows
}

data class CustomerReturnLineRequest(
    val salesInvoiceLineId: String,
    val qty: Double,
)

sealed class CustomerReturnAbandonResult {
    data object Abandoned : CustomerReturnAbandonResult()
    data class Confirmed(val caseId: String) : CustomerReturnAbandonResult()
}

internal fun validateCustomerReturnLines(
    lines: List<CustomerReturnLineRequest>,
): List<CustomerReturnLineRequest> {
    require(lines.size in 1..50) { "Return lines must contain between 1 and 50 items" }
    val normalizedIds = lines.map { line ->
        val id = line.salesInvoiceLineId.trim()
        require(caseUuid.matches(id)) { "Invalid invoice line identifier" }
        require(line.qty.isFinite() && line.qty > 0.0 && line.qty <= 1_000_000_000.0) {
            "Return quantity must be positive and bounded"
        }
        val scale = BigDecimal.valueOf(line.qty).stripTrailingZeros().scale()
        require(scale <= 3) { "Return quantity supports at most 3 decimal places" }
        id.lowercase()
    }
    require(normalizedIds.distinct().size == normalizedIds.size) { "Duplicate invoice lines are not allowed" }
    return lines
}

internal fun parseCustomerReturnAbandonResult(
    status: String?,
    caseId: String?,
): CustomerReturnAbandonResult = when (status) {
    "abandoned" -> {
        require(caseId == null) { "Unexpected case identifier for abandoned return" }
        CustomerReturnAbandonResult.Abandoned
    }
    "confirmed" -> {
        val id = caseId?.trim()
        require(id != null && caseUuid.matches(id)) { "Confirmed return status requires valid case identifier" }
        CustomerReturnAbandonResult.Confirmed(id.lowercase())
    }
    else -> throw IllegalArgumentException("Unexpected return abandon status")
}
