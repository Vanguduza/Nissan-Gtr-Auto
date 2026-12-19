package co.zw.nissangtr.customer.cart

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.Remove
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import co.zw.nissangtr.customer.rpc.CartLineSummary
import co.zw.nissangtr.customer.rpc.CatalogProduct
import co.zw.nissangtr.customer.rpc.CollectionWarehouse
import co.zw.nissangtr.customer.rpc.CurrencyCode
import co.zw.nissangtr.customer.rpc.DeliveryPaymentMethod
import co.zw.nissangtr.customer.rpc.FulfillmentMode
import co.zw.nissangtr.customer.rpc.RpcClient
import co.zw.nissangtr.customer.visual.GtrPremiumColors
import co.zw.nissangtr.customer.visual.PremiumEmptyState
import co.zw.nissangtr.customer.visual.PremiumMessageBanner
import co.zw.nissangtr.customer.visual.PremiumMessageKind
import co.zw.nissangtr.customer.visual.PremiumPrimaryButton
import co.zw.nissangtr.customer.visual.PremiumScreenHeader
import co.zw.nissangtr.customer.visual.PremiumSecondaryButton
import co.zw.nissangtr.customer.visual.PremiumSectionHeader
import co.zw.nissangtr.customer.visual.R
import co.zw.nissangtr.ui.shop.ShopGtrPayMethod
import co.zw.nissangtr.ui.shop.ShopPaymentMethodList
import co.zw.nissangtr.ui.shop.ShopPaynowButton
import co.zw.nissangtr.ui.shop.ShopRemoteImage

/**
 * Preview-aligned cart. OEM stays internal; customer sees the friendly product description loaded
 * through the existing catalog read. Cart line count is small, so this presentation hydration is
 * bounded and does not require backend/schema changes.
 */
@Composable
fun CartScreen(
    rpc: RpcClient,
    onBack: () -> Unit,
    onContinueShopping: (() -> Unit)? = null,
    onPay: (invoiceId: String) -> Unit,
    onManageAddresses: (() -> Unit)? = null,
    onManageOrders: (() -> Unit)? = null,
    onCartChanged: () -> Unit = {},
    refreshKey: Int = 0,
    modifier: Modifier = Modifier,
    viewModel: CartViewModel = viewModel(
        key = "customer-cart",
        factory = CartViewModel.factory(rpc),
    ),
) {
    val state by viewModel.state.collectAsState()
    val cart = state.cart
    val lines = cart?.lines.orEmpty()
    val hasLines = lines.isNotEmpty()
    val totalUnits = lines.filterNot { it.isCoreDeposit }.sumOf { it.qty.toInt().coerceAtLeast(1) }
    var payMethod by remember { mutableStateOf(ShopGtrPayMethod.Paynow) }
    val productByLine = remember { mutableStateMapOf<String, CatalogProduct?>() }

    LaunchedEffect(refreshKey) { viewModel.refresh() }

    LaunchedEffect(lines.map { it.id to it.oemPartNumber }) {
        lines.forEach { line ->
            val oem = line.oemPartNumber?.trim()?.takeIf { it.isNotEmpty() } ?: return@forEach
            if (!productByLine.containsKey(line.id)) {
                productByLine[line.id] = runCatching { rpc.loadCatalogProduct(oem) }.getOrNull()
            }
        }
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(GtrPremiumColors.Background),
    ) {
        PremiumScreenHeader(
            title = "Your Cart",
            subtitle = if (hasLines) "$totalUnits item(s)" else null,
            onBack = onBack,
            trailing = {
                if (onManageOrders != null) {
                    TextButton(onClick = onManageOrders) {
                        Text("Orders", color = GtrPremiumColors.RedBright)
                    }
                }
            },
        )

        if (!hasLines && state.lastInvoiceId == null && state.placedOnDeliveryId == null) {
            Box(
                Modifier.fillMaxSize().padding(24.dp),
                contentAlignment = Alignment.Center,
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    PremiumEmptyState(
                        title = "Your cart is empty",
                        body = "Add in-stock parts to continue.",
                        art = R.drawable.ic_mdi_cart,
                        artTint = GtrPremiumColors.TextSecondary,
                        artSize = 72.dp,
                    )
                    if (onContinueShopping != null) {
                        Spacer(Modifier.height(12.dp))
                        PremiumPrimaryButton(
                            "Shop now",
                            onContinueShopping,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }
            return
        }

        LazyColumn(
            modifier = Modifier.weight(1f),
            contentPadding = PaddingValues(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (cart?.checkoutOrderId != null) {
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        PremiumMessageBanner(
                            "This cart has an active checkout reservation. Cancel it before changing items.",
                            PremiumMessageKind.Info,
                        )
                        PremiumSecondaryButton(
                            text = if (state.busy) "Cancelling…" else "Cancel reservation",
                            onClick = { viewModel.cancelCheckoutReservation(onCartChanged) },
                            enabled = !state.busy,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }

            items(lines, key = { it.id }) { line ->
                PremiumCartLine(
                    line = line,
                    product = productByLine[line.id],
                    busy = state.busy,
                    onRemove = { viewModel.removeLine(line, onCartChanged) },
                    onDecrement = { viewModel.updateLineQty(line, line.qty - 1.0, onCartChanged) },
                    onIncrement = { viewModel.updateLineQty(line, line.qty + 1.0, onCartChanged) },
                )
            }

            item {
                Spacer(Modifier.height(8.dp))
                PremiumSectionHeader(title = "Delivery method")
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    FulfillmentCard(
                        title = "CLICK & COLLECT",
                        body = "Same-day counter pickup",
                        art = R.drawable.gtr_support_help_vin_search,
                        selected = state.fulfillmentMode == FulfillmentMode.IMMEDIATE,
                        onClick = { viewModel.onFulfillmentChange(FulfillmentMode.IMMEDIATE) },
                        modifier = Modifier.weight(1f),
                    )
                    FulfillmentCard(
                        title = "NATIONWIDE DELIVERY",
                        body = "Dispatch to your address",
                        art = R.drawable.gtr_support_delivery_van,
                        selected = state.fulfillmentMode == FulfillmentMode.DISPATCH,
                        onClick = { viewModel.onFulfillmentChange(FulfillmentMode.DISPATCH) },
                        modifier = Modifier.weight(1f),
                    )
                }
            }

            if (state.fulfillmentMode == FulfillmentMode.IMMEDIATE && state.warehouses.size > 1) {
                item {
                    val productLines = lines.filterNot { it.isCoreDeposit }
                    Spacer(Modifier.height(10.dp))
                    PremiumSectionHeader(title = "Collection point")
                    Spacer(Modifier.height(6.dp))
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        state.warehouses.forEach { wh ->
                            val selected = state.selectedWarehouseId == wh.id
                            val inStockCount = if (productLines.isEmpty()) 0 else productLines.count { line ->
                                val available = state.stockByItemWarehouse[line.stockItemId]?.get(wh.id) ?: 0.0
                                available >= line.qty
                            }
                            val availability = when {
                                productLines.isEmpty() || state.stockByItemWarehouse.isEmpty() -> null
                                inStockCount == productLines.size -> "All items in stock"
                                inStockCount == 0 -> "Out of stock here"
                                else -> "$inStockCount/${productLines.size} items in stock"
                            }
                            CollectionPointCard(
                                warehouse = wh,
                                availabilityLabel = availability,
                                allInStock = productLines.isNotEmpty() && state.stockByItemWarehouse.isNotEmpty() && inStockCount == productLines.size,
                                selected = selected,
                                enabled = !state.busy,
                                onClick = { viewModel.selectCollectionWarehouse(wh.id) },
                            )
                        }
                    }
                }
            }

            if (state.fulfillmentMode == FulfillmentMode.DISPATCH) {
                item {
                    Spacer(Modifier.height(10.dp))
                    PremiumSectionHeader(
                        title = "Shipping address",
                        action = if (onManageAddresses != null) "Change" else null,
                        onAction = onManageAddresses,
                    )
                    if (state.addresses.isEmpty()) {
                        Text(
                            "No shipping address saved.",
                            color = GtrPremiumColors.TextSecondary,
                            modifier = Modifier.padding(top = 8.dp),
                        )
                    } else {
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            state.addresses.forEach { addr ->
                                FilterChip(
                                    selected = state.selectedAddressId == addr.id,
                                    onClick = { viewModel.onAddressSelect(addr.id) },
                                    enabled = !state.busy,
                                    label = { Text(addr.summaryLabel()) },
                                )
                            }
                        }
                    }
                }
            }

            item {
                Spacer(Modifier.height(10.dp))
                PremiumSectionHeader(title = "Settle currency")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = state.currency == CurrencyCode.USD,
                        onClick = { viewModel.onCurrencyChange(CurrencyCode.USD) },
                        enabled = !state.busy,
                        label = { Text("USD") },
                    )
                    FilterChip(
                        selected = state.currency == CurrencyCode.ZIG,
                        onClick = { viewModel.onCurrencyChange(CurrencyCode.ZIG) },
                        enabled = !state.busy && state.deliveryPayment == DeliveryPaymentMethod.PREPAY,
                        label = { Text("ZiG") },
                    )
                }
                if (state.deliveryPayment != DeliveryPaymentMethod.PREPAY) {
                    Text(
                        "Pay on delivery is collected in USD.",
                        color = GtrPremiumColors.TextSecondary,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(top = 4.dp),
                    )
                }
            }

            item {
                Spacer(Modifier.height(10.dp))
                PremiumSectionHeader(title = "When will you pay?")
                val dispatch = state.fulfillmentMode == FulfillmentMode.DISPATCH
                val onDelivery = state.deliveryPayment != DeliveryPaymentMethod.PREPAY
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = !onDelivery,
                        onClick = { viewModel.onDeliveryPaymentChange(DeliveryPaymentMethod.PREPAY) },
                        enabled = !state.busy,
                        label = { Text("Pay now online") },
                    )
                    FilterChip(
                        selected = onDelivery,
                        onClick = { viewModel.onDeliveryPaymentChange(DeliveryPaymentMethod.CASH_OR_CARD_ON_DELIVERY) },
                        enabled = !state.busy && dispatch && state.suspension == null,
                        label = { Text("Pay on delivery") },
                    )
                }
                if (state.suspension != null) {
                    Text(
                        "Pay on delivery is not available: your account is suspended until what you owe " +
                            "(${state.suspension?.owedText}) is settled. Pay online now instead.",
                        color = GtrPremiumColors.TextSecondary,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(top = 4.dp),
                    )
                } else if (!dispatch) {
                    Text(
                        "Pay on delivery is only for nationwide delivery.",
                        color = GtrPremiumColors.TextSecondary,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(top = 4.dp),
                    )
                } else if (onDelivery) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.padding(top = 6.dp),
                    ) {
                        listOf(
                            DeliveryPaymentMethod.CASH_OR_CARD_ON_DELIVERY to "Cash or card",
                            DeliveryPaymentMethod.CASH_ON_DELIVERY to "Cash",
                            DeliveryPaymentMethod.CARD_ON_DELIVERY to "Card",
                        ).forEach { (method, label) ->
                            FilterChip(
                                selected = state.deliveryPayment == method,
                                onClick = { viewModel.onDeliveryPaymentChange(method) },
                                enabled = !state.busy,
                                label = { Text(label) },
                            )
                        }
                    }
                    Text(
                        CartViewModel.deliveryPaymentHint(state.deliveryPayment),
                        color = GtrPremiumColors.TextSecondary,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(top = 4.dp),
                    )
                }
            }

            if (state.deliveryPayment == DeliveryPaymentMethod.PREPAY) item {
                Spacer(Modifier.height(10.dp))
                PremiumSectionHeader(title = "Payment method")
                ShopPaymentMethodList(
                    selected = payMethod,
                    onSelect = { payMethod = it },
                    methods = listOf(ShopGtrPayMethod.Paynow),
                )
                Text(
                    "Secure payment opens after your order is placed.",
                    color = GtrPremiumColors.TextSecondary,
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(top = 8.dp),
                )
            }

            state.error?.let { item { PremiumMessageBanner(it, PremiumMessageKind.Error) } }
            state.message?.let { item { PremiumMessageBanner(it, PremiumMessageKind.Success) } }
            if (state.placedOnDeliveryId != null && onManageOrders != null) {
                item { PremiumPrimaryButton("View my orders", onManageOrders, modifier = Modifier.fillMaxWidth()) }
            }

            item { Spacer(Modifier.height(24.dp)) }
        }

        if (hasLines) {
            Card(
                colors = CardDefaults.cardColors(containerColor = GtrPremiumColors.Surface),
                shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
            ) {
                Column(Modifier.fillMaxWidth().padding(14.dp)) {
                    Row(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text("Total", color = GtrPremiumColors.TextSecondary)
                        Text(
                            "${cart?.currency?.rpcValue ?: "USD"} · $totalUnits item(s)",
                            color = GtrPremiumColors.TextPrimary,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                    Spacer(Modifier.height(10.dp))
                    if (state.deliveryPayment == DeliveryPaymentMethod.PREPAY && state.lastInvoiceId == null) {
                        ShopPaynowButton(
                            label = "Pay with Paynow",
                            onClick = { viewModel.checkout { id -> onPay(id) } },
                            enabled = !state.busy,
                            busy = state.busy,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    } else {
                        PremiumPrimaryButton(
                            text = when {
                                state.busy -> "Working…"
                                state.lastInvoiceId != null -> "Continue to secure payment"
                                state.deliveryPayment != DeliveryPaymentMethod.PREPAY -> "Place order — pay on delivery"
                                else -> "Checkout"
                            },
                            onClick = {
                                val invoice = state.lastInvoiceId
                                if (invoice != null) onPay(invoice)
                                else viewModel.checkout { id -> onPay(id) }
                            },
                            enabled = !state.busy,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun PremiumCartLine(
    line: CartLineSummary,
    product: CatalogProduct?,
    busy: Boolean,
    onRemove: () -> Unit,
    onDecrement: () -> Unit,
    onIncrement: () -> Unit,
) {
    Card(
        colors = CardDefaults.cardColors(containerColor = GtrPremiumColors.SurfaceRaised),
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.dp, GtrPremiumColors.Border),
    ) {
        Row(
            Modifier.fillMaxWidth().padding(10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                Modifier
                    .size(72.dp)
                    .background(GtrPremiumColors.SurfaceSoft, RoundedCornerShape(10.dp)),
                contentAlignment = Alignment.Center,
            ) {
                ShopRemoteImage(
                    url = product?.imageUrls?.firstOrNull(),
                    contentDescription = product?.name,
                    modifier = Modifier.fillMaxSize().padding(5.dp),
                    contentScale = ContentScale.Fit,
                    placeholderLabel = null,
                )
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    product?.name ?: if (line.isCoreDeposit) "Refundable core deposit" else "Part in your cart",
                    color = GtrPremiumColors.TextPrimary,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                line.unitPriceUsd?.let {
                    Text(
                        "USD %.2f".format(it),
                        color = GtrPremiumColors.TextPrimary,
                        fontWeight = FontWeight.Bold,
                    )
                }
                if (line.isCoreDeposit) {
                    Text(
                        "Qty ${formatCartQty(line.qty)}",
                        color = GtrPremiumColors.TextSecondary,
                        style = MaterialTheme.typography.bodySmall,
                    )
                } else {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        IconButton(
                            onClick = onRemove,
                            enabled = !busy,
                            modifier = Modifier
                                .size(34.dp)
                                .background(GtrPremiumColors.SurfaceSoft, RoundedCornerShape(8.dp)),
                        ) {
                            Icon(
                                imageVector = Icons.Filled.DeleteOutline,
                                contentDescription = "Remove item",
                                tint = if (!busy) GtrPremiumColors.TextSecondary else GtrPremiumColors.TextSecondary.copy(alpha = 0.4f),
                                modifier = Modifier.size(18.dp),
                            )
                        }
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .background(GtrPremiumColors.SurfaceSoft, RoundedCornerShape(8.dp))
                                .border(1.dp, GtrPremiumColors.Border, RoundedCornerShape(8.dp)),
                        ) {
                            IconButton(
                                onClick = onDecrement,
                                enabled = !busy,
                                modifier = Modifier.size(34.dp),
                            ) {
                                Icon(
                                    imageVector = Icons.Filled.Remove,
                                    contentDescription = "Decrease quantity",
                                    tint = if (!busy) GtrPremiumColors.TextPrimary else GtrPremiumColors.TextSecondary,
                                    modifier = Modifier.size(16.dp),
                                )
                            }
                            Text(
                                formatCartQty(line.qty),
                                color = GtrPremiumColors.TextPrimary,
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.padding(horizontal = 8.dp),
                            )
                            IconButton(
                                onClick = onIncrement,
                                enabled = !busy,
                                modifier = Modifier.size(34.dp),
                            ) {
                                Icon(
                                    imageVector = Icons.Filled.Add,
                                    contentDescription = "Increase quantity",
                                    tint = if (!busy) GtrPremiumColors.TextPrimary else GtrPremiumColors.TextSecondary,
                                    modifier = Modifier.size(16.dp),
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun CollectionPointCard(
    warehouse: CollectionWarehouse,
    availabilityLabel: String?,
    allInStock: Boolean,
    selected: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = enabled, onClick = onClick),
        colors = CardDefaults.cardColors(containerColor = GtrPremiumColors.SurfaceRaised),
        border = BorderStroke(
            if (selected) 2.dp else 1.dp,
            if (selected) GtrPremiumColors.Red else GtrPremiumColors.Border,
        ),
        shape = RoundedCornerShape(12.dp),
    ) {
        Row(
            Modifier.fillMaxWidth().padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    warehouse.name,
                    color = GtrPremiumColors.TextPrimary,
                    fontWeight = FontWeight.SemiBold,
                )
                warehouse.collectionPoint?.takeIf { it.isNotBlank() }?.let { point ->
                    Text(
                        point,
                        color = GtrPremiumColors.TextSecondary,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
                availabilityLabel?.let { label ->
                    Text(
                        label,
                        color = if (allInStock) GtrPremiumColors.TextPrimary else GtrPremiumColors.RedBright,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Medium,
                    )
                }
            }
            if (selected) {
                Box(
                    Modifier
                        .size(22.dp)
                        .background(GtrPremiumColors.Red, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.Filled.Check,
                        contentDescription = "Selected",
                        tint = androidx.compose.ui.graphics.Color.White,
                        modifier = Modifier.size(14.dp),
                    )
                }
            }
        }
    }
}

private fun formatCartQty(qty: Double): String =
    if (qty % 1.0 == 0.0) qty.toInt().toString() else qty.toString()

@Composable
private fun FulfillmentCard(
    title: String,
    body: String,
    art: Int,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Card(
        modifier = modifier.clickable(onClick = onClick),
        colors = CardDefaults.cardColors(containerColor = GtrPremiumColors.SurfaceRaised),
        border = BorderStroke(
            if (selected) 2.dp else 1.dp,
            if (selected) GtrPremiumColors.Red else GtrPremiumColors.Border,
        ),
        shape = RoundedCornerShape(12.dp),
    ) {
        Box(Modifier.fillMaxWidth().height(132.dp)) {
            androidx.compose.foundation.Image(
                painter = painterResource(art),
                contentDescription = null,
                modifier = Modifier.align(Alignment.BottomEnd).size(86.dp),
                contentScale = ContentScale.Fit,
            )
            Column(Modifier.padding(10.dp).width(104.dp)) {
                Text(
                    title,
                    color = GtrPremiumColors.TextPrimary,
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    body,
                    color = GtrPremiumColors.TextSecondary,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            if (selected) {
                Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .padding(8.dp)
                        .size(22.dp)
                        .background(GtrPremiumColors.Red, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Filled.Check, null, tint = androidx.compose.ui.graphics.Color.White, modifier = Modifier.size(14.dp))
                }
            }
        }
    }
}
