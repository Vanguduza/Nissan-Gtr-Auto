package co.zw.nissangtr.customer.orders

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.LocalShipping
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import co.zw.nissangtr.customer.rpc.CustomerCaseKind
import co.zw.nissangtr.customer.rpc.CustomerOrder
import co.zw.nissangtr.customer.rpc.FulfillmentMode
import co.zw.nissangtr.customer.rpc.InvoiceSummary
import co.zw.nissangtr.customer.rpc.RpcClient
import co.zw.nissangtr.customer.visual.GtrPremiumColors
import co.zw.nissangtr.customer.visual.PremiumEmptyState
import co.zw.nissangtr.customer.visual.PremiumMessageBanner
import co.zw.nissangtr.customer.visual.PremiumMessageKind
import co.zw.nissangtr.customer.visual.PremiumOrderTimeline
import co.zw.nissangtr.customer.visual.PremiumPrimaryButton
import co.zw.nissangtr.customer.visual.PremiumScreenHeader
import co.zw.nissangtr.customer.visual.PremiumSecondaryButton
import co.zw.nissangtr.customer.visual.PremiumStatusChip
import co.zw.nissangtr.customer.visual.PremiumStatusTone
import co.zw.nissangtr.customer.visual.PremiumSurfaceCard

@Composable
fun OrdersScreen(
    rpc: RpcClient,
    onBack: () -> Unit,
    onTrackDelivery: (jobId: String?, token: String?) -> Unit = { _, _ -> },
    modifier: Modifier = Modifier,
    viewModel: OrdersViewModel = viewModel(factory = OrdersViewModel.factory(rpc)),
) {
    val state by viewModel.state.collectAsState()

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(GtrPremiumColors.Background),
    ) {
        PremiumScreenHeader(
            title = "Orders",
            subtitle = "History, status and delivery",
            onBack = onBack,
        )

        LazyColumn(
            modifier = Modifier.weight(1f),
            contentPadding = PaddingValues(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (state.invoices.isEmpty() && !state.busy) {
                item { PremiumEmptyState(title = "No orders yet", body = "Orders you place will appear here.") }
            }
            items(state.invoices, key = { it.id }) { invoice ->
                PremiumInvoiceCard(
                    invoice = invoice,
                    onClick = { if (!state.busy) viewModel.loadOrder(invoice.id) },
                )
            }

            state.selected?.let { order ->
                item {
                    Spacer(Modifier.padding(top = 4.dp))
                    PremiumSurfaceCard {
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Row(
                                Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(
                                        order.documentNumber ?: "Order",
                                        color = GtrPremiumColors.TextPrimary,
                                        style = MaterialTheme.typography.titleMedium,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                    Text(
                                        "${order.currency.rpcValue} %.2f".format(order.total),
                                        color = GtrPremiumColors.TextSecondary,
                                    )
                                }
                                PremiumStatusChip(
                                    label = order.status,
                                    tone = statusTone(order.status),
                                )
                            }

                            PremiumOrderTimeline(
                                labels = orderStageLabels(order),
                                activeIndex = orderStageIndex(order),
                            )

                            if (canCancelUnpaidOrder(order)) {
                                PremiumSecondaryButton(
                                    text = if (state.busy) "Cancelling…" else "Cancel unpaid order",
                                    onClick = { viewModel.cancelUnpaidOrder(order.invoiceId) },
                                    enabled = !state.busy,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            }

                            state.deliveryCode?.let { c ->
                                DeliveryCodeCard(c.code)
                            }
                            order.activeDeliveryJobId?.let { jobId ->
                                PremiumPrimaryButton(
                                    text = "Track delivery",
                                    onClick = { onTrackDelivery(jobId, null) },
                                    enabled = !state.busy,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                Text(
                                    "Tracking shows the latest permitted location and ETA only.",
                                    color = GtrPremiumColors.TextSecondary,
                                    style = MaterialTheme.typography.bodySmall,
                                )
                            }
                        }
                    }
                }
            }

            item {
                PremiumSurfaceCard {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Returns and warranty", fontWeight = FontWeight.SemiBold, color = GtrPremiumColors.TextPrimary)
                        CustomerCaseKind.entries.forEach { kind ->
                            PremiumSecondaryButton(
                                text = "View ${kind.title.lowercase()}",
                                onClick = { viewModel.loadCases(kind) },
                                enabled = !state.casesBusy,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        if (state.caseActor != null && state.caseActor == rpc.currentUserId()) {
                            state.caseKind?.let { kind ->
                                Text(kind.title, fontWeight = FontWeight.SemiBold)
                                if (state.casesBusy) Text("Loading case history…")
                                state.casesError?.let { PremiumMessageBanner(it, PremiumMessageKind.Error) }
                                if (!state.casesBusy && state.casesError == null && state.cases.isEmpty()) {
                                    Text("No visible cases recorded.", color = GtrPremiumColors.TextSecondary)
                                }
                                state.cases.forEach { row ->
                                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Text(row.statusLabel().orEmpty(), fontWeight = FontWeight.SemiBold)
                                        SelectionContainer {
                                            Text("Reference: ${row.id}", style = MaterialTheme.typography.bodySmall, color = GtrPremiumColors.TextSecondary)
                                        }
                                        state.invoices.firstOrNull { it.id.equals(row.invoiceId, ignoreCase = true) }
                                            ?.documentNumber?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                                        Text("Updated: ${row.updatedAt.substringBefore('T')}", style = MaterialTheme.typography.bodySmall, color = GtrPremiumColors.TextSecondary)
                                    }
                                }
                                if (state.casesHasMore) PremiumSecondaryButton(
                                    text = "Load more cases",
                                    onClick = { viewModel.loadCases(kind, more = true) },
                                    enabled = !state.casesBusy,
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            }
                        }
                    }
                }
            }
            item {
                PremiumSecondaryButton(
                    text = "Track with share token",
                    onClick = { onTrackDelivery(null, null) },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            item {
                PremiumSecondaryButton(
                    text = if (state.busy) "Refreshing…" else "Refresh",
                    onClick = viewModel::refresh,
                    enabled = !state.busy,
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            state.message?.let { item { PremiumMessageBanner(it, PremiumMessageKind.Success) } }
            state.error?.let { item { PremiumMessageBanner(it, PremiumMessageKind.Error) } }
            item { Spacer(Modifier.padding(bottom = 16.dp)) }
        }
    }
}

@Composable
private fun PremiumInvoiceCard(
    invoice: InvoiceSummary,
    onClick: () -> Unit,
) {
    PremiumSurfaceCard(onClick = onClick) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(
                    invoice.documentNumber ?: "Order",
                    color = GtrPremiumColors.TextPrimary,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    "${invoice.currency.rpcValue} %.2f".format(invoice.total),
                    color = GtrPremiumColors.TextSecondary,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            PremiumStatusChip(invoice.status, statusTone(invoice.status))
        }
    }
}

/** The code the driver asks for: shown big, with when to give it. */
@Composable
internal fun DeliveryCodeCard(code: String) {
    Column(Modifier.fillMaxWidth()) {
        Text("Delivery code", color = GtrPremiumColors.TextSecondary, style = MaterialTheme.typography.labelMedium)
        Text(
            code.chunked(3).joinToString(" "),
            style = MaterialTheme.typography.headlineMedium,
            fontWeight = FontWeight.Bold,
        )
        Text(
            "Give it to the driver only once you have checked your parts.",
            color = GtrPremiumColors.TextSecondary,
            style = MaterialTheme.typography.bodySmall,
        )
    }
}

private fun statusTone(status: String): PremiumStatusTone {
    val s = status.lowercase()
    return when {
        "deliver" in s || "paid" in s || "complete" in s -> PremiumStatusTone.Success
        "cancel" in s || "fail" in s -> PremiumStatusTone.Danger
        "process" in s || "prepar" in s || "pending" in s -> PremiumStatusTone.Warning
        else -> PremiumStatusTone.Neutral
    }
}

private fun orderStageLabels(order: CustomerOrder): List<String> =
    when (order.fulfillmentMode) {
        FulfillmentMode.IMMEDIATE -> listOf(
            "Order received",
            "Picked",
            "Ready for counter pickup",
            "Collected",
        )
        FulfillmentMode.DISPATCH -> listOf(
            "Order received",
            "Picked",
            "Out for delivery",
            "Delivered",
        )
    }

private fun orderStageIndex(order: CustomerOrder): Int {
    val status = order.status.lowercase()
    val pickStatus = order.pickListStatus.orEmpty().lowercase()
    val noteStatus = order.deliveryNoteStatus.orEmpty().lowercase()
    return when {
        "deliver" in status || "collect" in status || "complete" in status -> 3
        order.activeDeliveryJobId != null ||
            "dispatch" in status ||
            "ready" in status ||
            noteStatus in setOf("submitted", "dispatched", "ready", "ready_for_pickup") -> 2
        "process" in status ||
            "prepar" in status ||
            "pick" in status ||
            pickStatus in setOf("picked", "completed", "in_progress", "packed") -> 1
        else -> 0
    }
}

private fun canCancelUnpaidOrder(order: CustomerOrder): Boolean =
    order.status.lowercase() in setOf("awaiting_payment", "payment_pending", "payment_failed") &&
        order.amountPaid <= 0.0
