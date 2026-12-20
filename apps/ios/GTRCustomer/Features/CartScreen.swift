import SwiftUI

/// Cart / checkout — KMP pattern: back · lines · delivery · payment · secure pay · orders.
struct CartScreen: View {
    @EnvironmentObject private var session: StorefrontSession
    var onPay: ((UUID) -> Void)? = nil
    var onManageOrders: (() -> Void)? = nil
    var onCartChanged: (() -> Void)? = nil
    @State private var cart: CartSummary?
    @State private var addresses: [CustomerAddress] = []
    @State private var selectedAddressId: UUID?
    @State private var warehouses: [CollectionWarehouse] = []
    @State private var selectedWarehouseId: UUID?
    @State private var stockByItemWarehouse: [UUID: [UUID: Decimal]] = [:]
    @State private var status: String?
    @State private var busy = false
    @State private var lastInvoiceId: UUID?
    @State private var fulfillmentMode: FulfillmentMode = .immediate
    @State private var settleCurrency: StorefrontCurrency = .USD
    @State private var zigRate: Decimal = 1
    @State private var deliveryPayment: DeliveryPaymentMethod = .prepay
    @State private var placedOnDeliveryId: UUID?

    var body: some View {
        ZStack(alignment: .bottom) {
            ShopTabBody {
                if let cart, !cart.lines.isEmpty {
                    if cart.checkoutOrderId != nil {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("This cart has an active checkout reservation. Cancel it before editing items.")
                                .font(GTRType.body(.footnote))
                                .foregroundStyle(GTRColors.steel)
                            Button(busy ? "Cancelling…" : "Cancel reservation") {
                                Task { await cancelReservation() }
                            }
                            .font(GTRType.label(.subheadline))
                            .buttonStyle(.bordered)
                            .tint(GTRColors.primary)
                            .disabled(busy)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                        .background(GTRColors.warning.opacity(0.12), in: RoundedRectangle(cornerRadius: GTRRadius.control))
                    }

                    ForEach(cart.lines) { line in
                        ShopCartLineRow(
                            oem: line.oemPartNumber,
                            title: line.description ?? "Part",
                            priceLabel: StorefrontFormat.money(line.unitPrice, currency: line.currency),
                            qty: formattedQty(line.qty),
                            imageUrl: line.imageUrl,
                            isCoreDeposit: line.isCoreDeposit,
                            busy: busy,
                            onRemove: { Task { await setLineQty(line, nextQty: 0) } },
                            onDecrement: { Task { await setLineQty(line, nextQty: max(0, line.qty - 1)) } },
                            onIncrement: { Task { await setLineQty(line, nextQty: line.qty + 1) } }
                        )
                        Divider().overlay(GTRColors.mist)
                    }
                } else {
                    ShopHonestEmpty(
                        title: "Basket is empty",
                        bodyText: "No items."
                    )
                }

                deliveryAndPaySection

                if let onManageOrders {
                    Button("Order management · track & history", action: onManageOrders)
                        .font(GTRType.label(.body))
                        .padding(.top, 8)
                }

                if let status {
                    Text(status)
                        .font(GTRType.body(.footnote))
                        .foregroundStyle(GTRColors.silverDim)
                }
            }
            .padding(.bottom, cartHasLines ? 120 : 0)

            if cartHasLines || lastInvoiceId != nil {
                if deliveryPayment == .prepay && lastInvoiceId == nil {
                    VStack(spacing: 8) {
                        HStack {
                            Text("Total")
                                .font(GTRType.body(.subheadline))
                                .foregroundStyle(GTRColors.silverDim)
                            Spacer()
                            Text("\(cartTotalLabel) · \(totalUnits) item(s)")
                                .font(GTRType.displaySemi(.headline))
                        }
                        Button {
                            Task { await checkout() }
                        } label: {
                            HStack(spacing: 10) {
                                Image("PaynowBadge")
                                    .resizable()
                                    .scaledToFit()
                                    .frame(height: 28)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 3)
                                    .background(Color.white, in: RoundedRectangle(cornerRadius: 6))
                                Text(busy ? "Opening Paynow…" : "Pay with Paynow")
                                    .font(GTRType.displaySemi(.subheadline))
                                    .foregroundStyle(Color.white)
                            }
                            .frame(maxWidth: .infinity)
                            .frame(height: 52)
                            .background(Color(red: 0.04, green: 0.33, blue: 0.90), in: RoundedRectangle(cornerRadius: 10))
                        }
                        .disabled(busy || dispatchNeedsAddress)
                        .accessibilityLabel("Pay with Paynow")
                    }
                    .padding(16)
                    .background(GTRColors.chalk)
                    .overlay(alignment: .top) { Divider().overlay(GTRColors.mist) }
                } else {
                    ShopProceedButtonBox(
                        totalLabel: "\(cartTotalLabel) · \(totalUnits) item(s)",
                        ctaTitle: lastInvoiceId != nil
                            ? "Continue to secure payment"
                            : "Place order — pay on delivery",
                        enabled: !busy && !dispatchNeedsAddress,
                        onCta: {
                            if let lastInvoiceId {
                                onPay?(lastInvoiceId)
                            } else {
                                Task { await checkout() }
                            }
                        }
                    )
                }
            }
        }
        .background(GTRColors.chalk.ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .navigationTitle("Cart")
        .task { await refresh() }
        .refreshable { await refresh() }
    }

    private var cartHasLines: Bool {
        guard let cart else { return false }
        return !cart.lines.isEmpty
    }

    private var totalUnits: Int {
        guard let cart else { return 0 }
        return cart.lines
            .filter { !$0.isCoreDeposit }
            .reduce(0) { $0 + max(1, NSDecimalNumber(decimal: $1.qty).intValue) }
    }

    private func formattedQty(_ qty: Decimal) -> String {
        let num = NSDecimalNumber(decimal: qty)
        if num.doubleValue.truncatingRemainder(dividingBy: 1) == 0 {
            return String(num.intValue)
        }
        return "\(qty)"
    }

    private var cartTotalLabel: String {
        guard let cart else { return "—" }
        let subtotal = cart.lines.reduce(Decimal.zero) { $0 + ($1.unitPrice * $1.qty) }
        return StorefrontFormat.money(subtotal, currency: cart.currency)
    }

    @ViewBuilder
    private var deliveryAndPaySection: some View {
        ShopMerchTitleRow(title: "Delivery", actionLabel: nil)
        Picker("Fulfillment", selection: $fulfillmentMode) {
            Text("Click & collect").tag(FulfillmentMode.immediate)
            Text("Nationwide delivery").tag(FulfillmentMode.dispatch)
        }
        .pickerStyle(.segmented)

        if fulfillmentMode == .immediate && warehouses.count > 1 {
            let productLines = (cart?.lines ?? []).filter { !$0.isCoreDeposit }
            ShopMerchTitleRow(title: "Collection point", actionLabel: nil)
            VStack(spacing: 8) {
                ForEach(warehouses) { wh in
                    let selected = selectedWarehouseId == wh.id
                    let inStockCount = productLines.filter { line in
                        (stockByItemWarehouse[line.stockItemId]?[wh.id] ?? 0) >= line.qty
                    }.count
                    let availability: String? = {
                        guard !productLines.isEmpty, !stockByItemWarehouse.isEmpty else { return nil }
                        if inStockCount == productLines.count { return "All items in stock" }
                        if inStockCount == 0 { return "Out of stock here" }
                        return "\(inStockCount)/\(productLines.count) items in stock"
                    }()
                    Button {
                        Task { await selectCollectionWarehouse(wh.id) }
                    } label: {
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(wh.name)
                                    .font(GTRType.displaySemi(.subheadline))
                                    .foregroundStyle(GTRColors.steel)
                                if let point = wh.collectionPoint, !point.isEmpty {
                                    Text(point)
                                        .font(GTRType.body(.caption))
                                        .foregroundStyle(GTRColors.silverDim)
                                }
                                if let availability {
                                    Text(availability)
                                        .font(GTRType.label(.caption2))
                                        .foregroundStyle(inStockCount == productLines.count ? GTRColors.accent : GTRColors.primary)
                                }
                            }
                            Spacer()
                            if selected {
                                Image(systemName: "checkmark.circle.fill")
                                    .foregroundStyle(GTRColors.primary)
                            }
                        }
                        .padding(12)
                        .background(
                            selected ? GTRColors.primary.opacity(0.08) : Color.white,
                            in: RoundedRectangle(cornerRadius: 10)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 10)
                                .stroke(selected ? GTRColors.primary : GTRColors.mist, lineWidth: selected ? 1.5 : 1)
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(busy)
                }
            }
        }

        if fulfillmentMode == .dispatch {
            ShopMerchTitleRow(title: "Shipping address", actionLabel: nil)
            if addresses.isEmpty {
                ShopHonestEmpty(title: "Add an address", bodyText: "No shipping address.")
                NavigationLink("Manage addresses") { AddressScreen() }
            } else {
                ForEach(addresses) { addr in
                    ShopAddressPickerRow(
                        address: addr,
                        selected: selectedAddressId == addr.id,
                        onSelect: { selectedAddressId = addr.id }
                    )
                }
            }
        }

        ShopMerchTitleRow(title: "Settle currency", actionLabel: nil)
        Picker("Currency", selection: $settleCurrency) {
            Text("USD").tag(StorefrontCurrency.USD)
            Text("ZiG").tag(StorefrontCurrency.ZIG)
        }
        .pickerStyle(.segmented)
        .disabled(deliveryPayment != .prepay)
        .onChange(of: fulfillmentMode) { _, mode in
            if mode != .dispatch && deliveryPayment != .prepay {
                deliveryPayment = .prepay
            }
        }
        .onChange(of: deliveryPayment) { _, method in
            if method != .prepay {
                settleCurrency = .USD
            }
        }

        ShopMerchTitleRow(title: "Payment method", actionLabel: nil)
        VStack(alignment: .leading, spacing: 8) {
            Button {
                deliveryPayment = .prepay
            } label: {
                HStack(spacing: 12) {
                    Image("PaynowBadge")
                        .resizable()
                        .scaledToFit()
                        .frame(height: 30)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 4)
                        .background(Color.white, in: RoundedRectangle(cornerRadius: 6))
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Paynow")
                            .font(GTRType.displaySemi(.subheadline))
                            .foregroundStyle(.primary)
                        Text("EcoCash, ZimSwitch, Visa, Mastercard, OneMoney & InnBucks")
                            .font(GTRType.body(.caption))
                            .foregroundStyle(GTRColors.silverDim)
                    }
                    Spacer()
                    if deliveryPayment == .prepay {
                        Image(systemName: "checkmark.circle.fill")
                            .foregroundStyle(GTRColors.primary)
                    }
                }
                .padding(12)
                .background(
                    deliveryPayment == .prepay ? GTRColors.primary.opacity(0.08) : Color.white,
                    in: RoundedRectangle(cornerRadius: 10)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 10)
                        .stroke(deliveryPayment == .prepay ? GTRColors.primary : GTRColors.mist, lineWidth: deliveryPayment == .prepay ? 1.5 : 1)
                )
            }
            .buttonStyle(.plain)

            Button {
                if fulfillmentMode == .immediate && warehouses.count > 1 {
            let productLines = (cart?.lines ?? []).filter { !$0.isCoreDeposit }
            ShopMerchTitleRow(title: "Collection point", actionLabel: nil)
            VStack(spacing: 8) {
                ForEach(warehouses) { wh in
                    let selected = selectedWarehouseId == wh.id
                    let inStockCount = productLines.filter { line in
                        (stockByItemWarehouse[line.stockItemId]?[wh.id] ?? 0) >= line.qty
                    }.count
                    let availability: String? = {
                        guard !productLines.isEmpty, !stockByItemWarehouse.isEmpty else { return nil }
                        if inStockCount == productLines.count { return "All items in stock" }
                        if inStockCount == 0 { return "Out of stock here" }
                        return "\(inStockCount)/\(productLines.count) items in stock"
                    }()
                    Button {
                        Task { await selectCollectionWarehouse(wh.id) }
                    } label: {
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(wh.name)
                                    .font(GTRType.displaySemi(.subheadline))
                                    .foregroundStyle(GTRColors.steel)
                                if let point = wh.collectionPoint, !point.isEmpty {
                                    Text(point)
                                        .font(GTRType.body(.caption))
                                        .foregroundStyle(GTRColors.silverDim)
                                }
                                if let availability {
                                    Text(availability)
                                        .font(GTRType.label(.caption2))
                                        .foregroundStyle(inStockCount == productLines.count ? GTRColors.accent : GTRColors.primary)
                                }
                            }
                            Spacer()
                            if selected {
                                Image(systemName: "checkmark.circle.fill")
                                    .foregroundStyle(GTRColors.primary)
                            }
                        }
                        .padding(12)
                        .background(
                            selected ? GTRColors.primary.opacity(0.08) : Color.white,
                            in: RoundedRectangle(cornerRadius: 10)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 10)
                                .stroke(selected ? GTRColors.primary : GTRColors.mist, lineWidth: selected ? 1.5 : 1)
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(busy)
                }
            }
        }

        if fulfillmentMode == .dispatch {
                    deliveryPayment = .cashOrCardOnDelivery
                }
            } label: {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Pay on delivery")
                            .font(GTRType.displaySemi(.subheadline))
                            .foregroundStyle(fulfillmentMode == .dispatch ? .primary : GTRColors.silverDim)
                        Text(
                            fulfillmentMode == .dispatch
                                ? "Cash or card (Zimbabwe bank swipe machine) to the driver"
                                : "Only for nationwide delivery"
                        )
                            .font(GTRType.body(.caption))
                            .foregroundStyle(GTRColors.silverDim)
                    }
                    Spacer()
                    if deliveryPayment != .prepay {
                        Image(systemName: "checkmark.circle.fill")
                            .foregroundStyle(GTRColors.primary)
                    }
                }
                .padding(12)
                .background(
                    deliveryPayment != .prepay ? GTRColors.primary.opacity(0.08) : Color.white,
                    in: RoundedRectangle(cornerRadius: 10)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 10)
                        .stroke(deliveryPayment != .prepay ? GTRColors.primary : GTRColors.mist, lineWidth: deliveryPayment != .prepay ? 1.5 : 1)
                )
            }
            .buttonStyle(.plain)
            .disabled(fulfillmentMode != .dispatch)
            .opacity(fulfillmentMode == .dispatch ? 1 : 0.6)

            if deliveryPayment != .prepay && fulfillmentMode == .dispatch {
                Picker("Pay on delivery option", selection: $deliveryPayment) {
                    Text("Cash or card").tag(DeliveryPaymentMethod.cashOrCardOnDelivery)
                    Text("Cash").tag(DeliveryPaymentMethod.cashOnDelivery)
                    Text("Card").tag(DeliveryPaymentMethod.cardOnDelivery)
                }
                .pickerStyle(.segmented)
                Text(deliveryPayment.hint)
                    .font(GTRType.body(.caption))
                    .foregroundStyle(GTRColors.silverDim)
            }
        }
        if let placedOnDeliveryId {
            Text("Order \(placedOnDeliveryId.uuidString.prefix(8)) placed for pay on delivery.")
                .font(GTRType.body(.caption))
                .foregroundStyle(GTRColors.silverDim)
        }
    }

    private var dispatchNeedsAddress: Bool {
        fulfillmentMode == .dispatch && selectedAddressId == nil
    }

    private func refresh() async {
        busy = true
        defer { busy = false }
        do {
            zigRate = try await session.api.fetchZigExchangeRate(asOf: nil)
            cart = try await session.api.loadOpenCart()
            addresses = (try? await session.api.listOwnAddresses()) ?? []
            warehouses = (try? await session.api.listPublicCollectionWarehouses()) ?? []
            if let open = cart, !open.lines.isEmpty {
                let ids = Array(Set(open.lines.map(\.stockItemId)))
                stockByItemWarehouse = (try? await session.api.listPublicItemCollectionStock(stockItemIds: ids)) ?? [:]
            } else {
                stockByItemWarehouse = [:]
            }
            if selectedAddressId == nil {
                selectedAddressId = addresses.first(where: \.isDefault)?.id ?? addresses.first?.id
            }
            selectedWarehouseId = cart?.warehouseId
                ?? selectedWarehouseId
                ?? warehouses.first(where: { !$0.isRemote })?.id
                ?? warehouses.first?.id
            if let open = cart {
                fulfillmentMode = open.fulfillmentMode
                settleCurrency = open.currency
            }
            status = nil
        } catch {
            status = error.localizedDescription
        }
    }

    private func selectCollectionWarehouse(_ warehouseId: UUID) async {
        let previous = selectedWarehouseId
        selectedWarehouseId = warehouseId
        guard let open = cart, open.fulfillmentMode == .immediate else { return }
        do {
            if let orderId = open.checkoutOrderId {
                let unlockState = try await session.api.cancelCommerceOrder(orderId: orderId)
                if unlockState == "paid" {
                    await refresh()
                    return
                }
            }
            let resolved = try await session.api.setCartWarehouse(cartId: open.id, warehouseId: warehouseId)
            selectedWarehouseId = resolved
            if var current = cart, current.id == open.id {
                current.warehouseId = resolved
                current.checkoutOrderId = nil
                cart = current
            }
            status = nil
        } catch {
            selectedWarehouseId = previous
            status = error.localizedDescription
        }
    }

    private func setLineQty(_ line: CartLineSummary, nextQty: Decimal) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            _ = try await session.api.setCartLineQty(lineId: line.id, qty: max(0, nextQty))
            cart = try await session.api.loadOpenCart()
            if let open = cart, !open.lines.isEmpty {
                let ids = Array(Set(open.lines.map(\.stockItemId)))
                stockByItemWarehouse = (try? await session.api.listPublicItemCollectionStock(stockItemIds: ids)) ?? stockByItemWarehouse
            } else {
                stockByItemWarehouse = [:]
            }
            onCartChanged?()
            status = nil
        } catch {
            status = error.localizedDescription
        }
    }

    private func cancelReservation() async {
        guard !busy, let orderId = cart?.checkoutOrderId else { return }
        busy = true
        defer { busy = false }
        do {
            _ = try await session.api.cancelCommerceOrder(orderId: orderId)
            cart = try await session.api.loadOpenCart()
            onCartChanged?()
            status = "Reservation cancelled. You can edit your cart now."
        } catch {
            status = error.localizedDescription
        }
    }

    private func checkout() async {
        busy = true
        defer { busy = false }
        do {
            if fulfillmentMode == .dispatch, selectedAddressId == nil {
                status = "Select a delivery address for Nationwide dispatch"
                return
            }
            let rate: Decimal = settleCurrency == .ZIG
                ? (try await session.api.fetchZigExchangeRate(asOf: nil))
                : 1
            let open = try await session.api.ensureOpenCart(
                currency: deliveryPayment == .prepay ? settleCurrency : .USD,
                fulfillmentMode: fulfillmentMode,
                exchangeRate: deliveryPayment == .prepay ? rate : 1
            )
            if fulfillmentMode == .immediate, let whId = selectedWarehouseId, open.warehouseId != whId {
                _ = try? await session.api.setCartWarehouse(cartId: open.id, warehouseId: whId)
            }
            if deliveryPayment != .prepay {
                let invoiceId = try await session.api.checkoutCartOnDelivery(
                    cartId: open.id,
                    deliveryPaymentMethod: deliveryPayment
                )
                placedOnDeliveryId = invoiceId
                cart = nil
                onCartChanged?()
                status = "Order placed — pay the driver when it arrives."
                onManageOrders?()
                return
            }
            let invoiceId = try await session.api.checkoutCart(cartId: open.id)
            lastInvoiceId = invoiceId
            cart = nil
            onCartChanged?()
            status = "Order placed · opening Paynow…"
            onPay?(invoiceId)
        } catch {
            status = error.localizedDescription
        }
    }
}

#Preview {
    NavigationStack {
        CartScreen()
    }
    .environmentObject(StorefrontSession(api: FakeStorefrontApi()))
}
