package co.zw.nissangtr.customer.rpc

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
