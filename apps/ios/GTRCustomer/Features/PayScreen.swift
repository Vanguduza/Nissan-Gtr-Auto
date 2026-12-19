import SwiftUI

/// Pay initiate — ContiPay / Paynow create intent; shows intent id + stub redirect (no PSP crypto).
struct PayScreen: View {
    @EnvironmentObject private var session: StorefrontSession
    var initialInvoiceId: UUID? = nil
    @State private var orders: [CustomerOrder] = []
    @State private var selectedInvoiceId: UUID?
    @State private var paynowAmount: String = ""
    @State private var result: PaymentIntentResult?
    @State private var status: String?
    @State private var busy = false

    var body: some View {
        ShopDefaultScreen(
            title: "Secure payment",
            subtitle: nil,
            scrollable: false
        ) {
            List {
            Section("Invoice") {
                if orders.isEmpty {
                    Text("Checkout a cart first, or use the seeded demo order (Fake).")
                        .font(GTRType.body(.subheadline))
                        .foregroundStyle(GTRColors.silverDim)
                } else {
                    Picker("Order", selection: $selectedInvoiceId) {
                        Text("Select…").tag(UUID?.none)
                        ForEach(orders) { order in
                            Text(orderLabel(order)).tag(Optional(order.invoiceId))
                        }
                    }
                }
            }

            Section("Payment method") {
                HStack(spacing: 12) {
                    Image("PaynowBadge")
                        .resizable()
                        .scaledToFit()
                        .frame(height: 34)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 4)
                        .background(Color.white, in: RoundedRectangle(cornerRadius: 6))
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Paynow")
                            .font(GTRType.displaySemi(.headline))
                        Text("EcoCash, ZimSwitch, Visa, Mastercard, OneMoney & InnBucks")
                            .font(GTRType.body(.caption))
                            .foregroundStyle(GTRColors.silverDim)
                    }
                }
            }

            Section("Payment amount") {
                TextField("Leave blank for full balance", text: $paynowAmount).keyboardType(.decimalPad)
                Text("Enter an amount in the invoice currency to make a part payment.")
                    .font(GTRType.body(.footnote))
            }

            Section {
                Button { Task { await pay() } } label: {
                    HStack(spacing: 10) {
                        Image("PaynowBadge")
                            .resizable()
                            .scaledToFit()
                            .frame(height: 26)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.white, in: RoundedRectangle(cornerRadius: 6))
                        Text(busy ? "Opening Paynow…" : "Pay with Paynow")
                            .font(GTRType.displaySemi(.subheadline))
                            .foregroundStyle(Color.white)
                    }
                    .frame(maxWidth: .infinity)
                    .frame(height: 48)
                    .background(Color(red: 0.04, green: 0.33, blue: 0.90), in: RoundedRectangle(cornerRadius: 10))
                }
                .listRowInsets(EdgeInsets())
                .disabled(busy || selectedInvoiceId == nil)
                .accessibilityLabel("Pay with Paynow")
            }

            if let result {
                Section("Intent") {
                    LabeledContent("Rail", value: result.rail.title)
                    Text(result.intentId.uuidString)
                        .font(GTRType.label(.caption))
                        .monospaced()
                        .textSelection(.enabled)
                    if let url = result.checkoutURL {
                        Link("Open secure payment checkout", destination: url)
                    }
                    Text(result.stubMessage)
                        .font(GTRType.body(.footnote))
                        .foregroundStyle(GTRColors.silverDim)
                }
            }

            Section("Notes") {
                Text("Settlement is webhook / service_role only. Clients never hold Paynow secrets.")
                    .font(GTRType.body(.footnote))
                    .foregroundStyle(GTRColors.silverDim)
            }

            if let status {
                Section {
                    Text(status)
                        .font(GTRType.body(.footnote))
                        .foregroundStyle(GTRColors.silverDim)
                }
            }
            }
            .scrollContentBackground(.hidden)
            .background(GTRColors.chalk)
            .navigationBarTitleDisplayMode(.inline)
            .task {
                if let initialInvoiceId {
                    selectedInvoiceId = initialInvoiceId
                }
                await refresh()
            }
            .refreshable { await refresh() }
        }
    }

    private func orderLabel(_ order: CustomerOrder) -> String {
        let doc = order.documentNumber ?? String(order.invoiceId.uuidString.prefix(8))
        return "\(doc) · \(StorefrontFormat.money(order.amountOpen, currency: order.currency)) open"
    }

    private func refresh() async {
        busy = true
        defer { busy = false }
        do {
            orders = try await session.api.listOrders()
            if selectedInvoiceId == nil {
                selectedInvoiceId = orders.first(where: { $0.amountOpen > 0 })?.invoiceId
                    ?? orders.first?.invoiceId
            }
            status = nil
        } catch {
            status = error.localizedDescription
        }
    }

    private func pay() async {
        guard let invoiceId = selectedInvoiceId else { return }
        busy = true
        defer { busy = false }
        do {
            let entered = paynowAmount.trimmingCharacters(in: .whitespacesAndNewlines)
            let amount = entered.isEmpty ? nil : Decimal(string: entered, locale: Locale(identifier: "en_US_POSIX"))
            if !entered.isEmpty {
                guard let amount, amount > 0,
                      orders.first(where: { $0.invoiceId == invoiceId }).map({ amount <= $0.amountOpen }) ?? true else {
                    status = "Enter a valid amount up to the invoice balance."
                    result = nil
                    return
                }
            }
            result = try await session.api.createPaynowIntent(invoiceId: invoiceId, method: .ecocash, amount: amount)
            status = "Complete checkout in Paynow; payment confirmation is pending."
        } catch {
            result = nil
            status = error.localizedDescription
        }
    }
}

#Preview {
    NavigationStack {
        PayScreen()
    }
    .environmentObject(StorefrontSession(api: FakeStorefrontApi()))
}

typealias PayIntentScreen = PayScreen
