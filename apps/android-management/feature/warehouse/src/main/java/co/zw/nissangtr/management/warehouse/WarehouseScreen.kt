package co.zw.nissangtr.management.warehouse

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import co.zw.nissangtr.bridges.qr.QrScannerBridge
import co.zw.nissangtr.management.rpc.CurrencyCode
import co.zw.nissangtr.management.rpc.ReconciliationScope
import co.zw.nissangtr.management.rpc.RpcClient
import co.zw.nissangtr.management.rpc.ValuationMethod
import co.zw.nissangtr.management.rpc.WarehouseRef
import co.zw.nissangtr.ui.shop.ShopPrimaryButton
import co.zw.nissangtr.ui.shop.ShopSecondaryButton
import co.zw.nissangtr.ui.shop.ShopStaffPanel
import co.zw.nissangtr.ui.shop.ShopStaffScreen

private enum class WarehouseTab { Receive, Transfers, CycleCount }

/**
 * Warehouse scaffold: receive, dual-auth transfers, cycle-count draft/submit.
 * Explicit USD|ZIG. Bridge-First QR fills stock item from OEM — never browser.
 * Subfeatures are tabbed (FilterChip) for a cleaner ops layout.
 */
@Composable
fun WarehouseScreen(
    rpc: RpcClient,
    qr: QrScannerBridge,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    viewModel: WarehouseViewModel = viewModel(
        factory = WarehouseViewModel.factory(rpc, qr),
    ),
) {
    val state by viewModel.state.collectAsState()
    var tab by remember { mutableStateOf(WarehouseTab.Receive) }

    ShopStaffScreen(
        title = "Warehouse",
        subtitle = "Transfers · receiving",
        modifier = modifier,
        onBack = onBack,
    ) {
        ShopStaffPanel(title = "Operations") {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                WarehouseTab.entries.forEach { section ->
                    FilterChip(
                        selected = tab == section,
                        onClick = { tab = section },
                        label = {
                            Text(
                                when (section) {
                                    WarehouseTab.Receive -> "Receive"
                                    WarehouseTab.Transfers -> "Transfers"
                                    WarehouseTab.CycleCount -> "Cycle count"
                                },
                            )
                        },
                        enabled = !state.busy,
                    )
                }
            }
        }

        when (tab) {
            WarehouseTab.Receive -> ShopStaffPanel(title = "Receive") {
                WarehouseReceiveSection(state, viewModel)
            }
            WarehouseTab.Transfers -> ShopStaffPanel(title = "Transfers (dual-auth)") {
                WarehouseTransfersSection(state, viewModel)
            }
            WarehouseTab.CycleCount -> ShopStaffPanel(title = "Cycle count") {
                WarehouseCycleSection(state, viewModel)
            }
        }

        state.lastQrPayload?.let {
            Text("Last QR: $it", style = MaterialTheme.typography.bodySmall)
        }
        state.error?.let {
            Text(it, color = MaterialTheme.colorScheme.error)
        }
        state.message?.let {
            Text(it, style = MaterialTheme.typography.bodyMedium)
        }

        ShopSecondaryButton(label = "Back", onClick = onBack)
    }
}

@Composable
private fun WarehousePicker(
    label: String,
    warehouses: List<WarehouseRef>,
    selectedId: String,
    enabled: Boolean,
    onSelect: (String) -> Unit,
    fallbackFieldLabel: String,
) {
    if (warehouses.isNotEmpty()) {
        Text(label, style = MaterialTheme.typography.titleSmall)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            warehouses.forEach { wh ->
                FilterChip(
                    selected = selectedId == wh.id,
                    onClick = { onSelect(wh.id) },
                    label = { Text(wh.name) },
                    enabled = enabled,
                )
            }
        }
    } else {
        OutlinedTextField(
            value = selectedId,
            onValueChange = onSelect,
            label = { Text(fallbackFieldLabel) },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            enabled = enabled,
        )
    }
}

@Composable
private fun WarehouseReceiveSection(
    state: WarehouseUiState,
    viewModel: WarehouseViewModel,
) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        WarehousePicker(
            label = "To warehouse",
            warehouses = state.warehouses,
            selectedId = state.receiveWarehouseId,
            enabled = !state.busy,
            onSelect = viewModel::onReceiveWarehouseIdChange,
            fallbackFieldLabel = "To warehouse UUID",
        )
        OutlinedTextField(
            value = state.receiveNotes,
            onValueChange = viewModel::onReceiveNotesChange,
            label = { Text("Notes (optional)") },
            modifier = Modifier.fillMaxWidth(),
            enabled = !state.busy,
        )
        OutlinedTextField(
            value = state.receiveStockItemId,
            onValueChange = viewModel::onReceiveStockItemIdChange,
            label = { Text("Stock item UUID") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            enabled = !state.busy,
        )
        OutlinedButton(
            onClick = viewModel::scanQrForReceive,
            enabled = !state.busy,
            modifier = Modifier.fillMaxWidth(),
        ) { Text("Scan QR → fill receive item") }
        OutlinedTextField(
            value = state.receiveUomId,
            onValueChange = viewModel::onReceiveUomIdChange,
            label = { Text("UOM UUID") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            enabled = !state.busy,
        )
        OutlinedTextField(
            value = state.receiveQty,
            onValueChange = viewModel::onReceiveQtyChange,
            label = { Text("Qty") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            enabled = !state.busy,
        )
        OutlinedTextField(
            value = state.receiveUnitCost,
            onValueChange = viewModel::onReceiveUnitCostChange,
            label = { Text("Unit cost") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            enabled = !state.busy,
        )
        Text("Line currency", style = MaterialTheme.typography.titleSmall)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            CurrencyCode.entries.forEach { code ->
                FilterChip(
                    selected = state.receiveCurrency == code,
                    onClick = { viewModel.onReceiveCurrencyChange(code) },
                    label = { Text(code.rpcValue) },
                    enabled = !state.busy,
                )
            }
        }
        Text("Valuation", style = MaterialTheme.typography.titleSmall)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ValuationMethod.entries.forEach { method ->
                FilterChip(
                    selected = state.receiveValuation == method,
                    onClick = { viewModel.onReceiveValuationChange(method) },
                    label = { Text(method.rpcValue) },
                    enabled = !state.busy,
                )
            }
        }
        ShopPrimaryButton(
            label = "Post receipt",
            onClick = viewModel::postReceipt,
            enabled = !state.busy,
        )
    }
}

@Composable
private fun WarehouseTransfersSection(
    state: WarehouseUiState,
    viewModel: WarehouseViewModel,
) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        WarehousePicker(
            label = "From warehouse",
            warehouses = state.warehouses,
            selectedId = state.fromWarehouseId,
            enabled = !state.busy,
            onSelect = viewModel::onFromWarehouseIdChange,
            fallbackFieldLabel = "From warehouse UUID",
        )
        WarehousePicker(
            label = "To warehouse",
            warehouses = state.warehouses,
            selectedId = state.toWarehouseId,
            enabled = !state.busy,
            onSelect = viewModel::onToWarehouseIdChange,
            fallbackFieldLabel = "To warehouse UUID",
        )
        OutlinedTextField(
            value = state.transferNotes,
            onValueChange = viewModel::onTransferNotesChange,
            label = { Text("Notes (optional)") },
            modifier = Modifier.fillMaxWidth(),
            enabled = !state.busy,
        )
        OutlinedTextField(
            value = state.transferStockItemId,
            onValueChange = viewModel::onTransferStockItemIdChange,
            label = { Text("Stock item UUID") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            enabled = !state.busy,
        )
        OutlinedTextField(
            value = state.transferUomId,
            onValueChange = viewModel::onTransferUomIdChange,
            label = { Text("UOM UUID") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            enabled = !state.busy,
        )
        OutlinedTextField(
            value = state.transferQty,
            onValueChange = viewModel::onTransferQtyChange,
            label = { Text("Qty") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            enabled = !state.busy,
        )
        Button(
            onClick = viewModel::createTransfer,
            enabled = !state.busy,
            modifier = Modifier.fillMaxWidth(),
        ) { Text("Create transfer") }
        OutlinedTextField(
            value = state.transferEntryId,
            onValueChange = viewModel::onTransferEntryIdChange,
            label = { Text("Transfer entry UUID") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            enabled = !state.busy,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(
                onClick = viewModel::approveTransfer,
                enabled = !state.busy,
            ) { Text("Approve") }
            OutlinedButton(
                onClick = viewModel::rejectTransfer,
                enabled = !state.busy,
            ) { Text("Reject") }
        }
    }
}

@Composable
private fun WarehouseCycleSection(
    state: WarehouseUiState,
    viewModel: WarehouseViewModel,
) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        WarehousePicker(
            label = "Warehouse",
            warehouses = state.warehouses,
            selectedId = state.reconWarehouseId,
            enabled = !state.busy,
            onSelect = viewModel::onReconWarehouseIdChange,
            fallbackFieldLabel = "Warehouse UUID",
        )
        Text("Scope", style = MaterialTheme.typography.titleSmall)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ReconciliationScope.entries.forEach { scope ->
                FilterChip(
                    selected = state.reconScope == scope,
                    onClick = { viewModel.onReconScopeChange(scope) },
                    label = { Text(scope.rpcValue) },
                    enabled = !state.busy,
                )
            }
        }
        Text("Draft currency", style = MaterialTheme.typography.titleSmall)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            CurrencyCode.entries.forEach { code ->
                FilterChip(
                    selected = state.reconCurrency == code,
                    onClick = { viewModel.onReconCurrencyChange(code) },
                    label = { Text(code.rpcValue) },
                    enabled = !state.busy,
                )
            }
        }
        OutlinedTextField(
            value = state.reconExchangeRate,
            onValueChange = viewModel::onReconExchangeRateChange,
            label = { Text("Exchange rate (required for ZIG)") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            enabled = !state.busy,
        )
        OutlinedTextField(
            value = state.reconItemIds,
            onValueChange = viewModel::onReconItemIdsChange,
            label = { Text("Item UUIDs (partial, comma-separated)") },
            modifier = Modifier.fillMaxWidth(),
            enabled = !state.busy,
        )
        OutlinedTextField(
            value = state.reconNotes,
            onValueChange = viewModel::onReconNotesChange,
            label = { Text("Notes (optional)") },
            modifier = Modifier.fillMaxWidth(),
            enabled = !state.busy,
        )
        Button(
            onClick = viewModel::createReconDraft,
            enabled = !state.busy,
            modifier = Modifier.fillMaxWidth(),
        ) { Text("Create draft") }

        OutlinedTextField(
            value = state.reconciliationId,
            onValueChange = viewModel::onReconciliationIdChange,
            label = { Text("Reconciliation UUID") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            enabled = !state.busy,
        )
        OutlinedTextField(
            value = state.reconLineStockItemId,
            onValueChange = viewModel::onReconLineStockItemIdChange,
            label = { Text("Line stock item UUID") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            enabled = !state.busy,
        )
        OutlinedButton(
            onClick = viewModel::scanQrForCycleCount,
            enabled = !state.busy,
            modifier = Modifier.fillMaxWidth(),
        ) { Text("Scan QR → fill cycle-count line") }
        OutlinedTextField(
            value = state.reconCountedQty,
            onValueChange = viewModel::onReconCountedQtyChange,
            label = { Text("Counted qty") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            enabled = !state.busy,
        )
        Button(
            onClick = viewModel::upsertReconLines,
            enabled = !state.busy,
            modifier = Modifier.fillMaxWidth(),
        ) { Text("Upsert counted lines") }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(
                onClick = viewModel::submitRecon,
                enabled = !state.busy,
            ) { Text("Submit") }
            Button(
                onClick = viewModel::approveRecon,
                enabled = !state.busy,
            ) { Text("Approve") }
        }
        OutlinedTextField(
            value = state.cancelNotes,
            onValueChange = viewModel::onCancelNotesChange,
            label = { Text("Cancel notes (posted only)") },
            modifier = Modifier.fillMaxWidth(),
            enabled = !state.busy,
        )
        OutlinedButton(
            onClick = viewModel::cancelRecon,
            enabled = !state.busy,
            modifier = Modifier.fillMaxWidth(),
        ) { Text("Cancel posted recon") }
    }
}
