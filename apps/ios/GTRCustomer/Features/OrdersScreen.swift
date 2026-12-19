import SwiftUI

/// Orders list + detail — detail uses `get_customer_order`.
/// Active dispatch offers last-point track via `get_delivery_track_point`.
struct OrdersScreen: View {
    @EnvironmentObject private var session: StorefrontSession
    @State private var orders: [CustomerOrder] = []
    @State private var status: String?
    @State private var busy = false
    @State private var caseKind: CustomerCaseKind?
    @State private var caseActor: UUID?
    @State private var cases: [CustomerCaseSummary] = []
    @State private var caseBusy = false
    @State private var caseError: String?
    @State private var caseHasMore = false

    var body: some View {
        ShopDefaultScreen(title: "Orders", subtitle: nil, scrollable: false) {
            List {
            if orders.isEmpty {
                Text("No orders yet")
                    .font(GTRType.body(.subheadline))
                    .foregroundStyle(GTRColors.silverDim)
            }
            ForEach(orders) { order in
                NavigationLink {
                    OrderDetailScreen(invoiceId: order.invoiceId)
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(order.documentNumber ?? String(order.invoiceId.uuidString.prefix(8)) + "…")
                            .font(GTRType.displaySemi(.headline))
                        Text("\(order.status) · \(StorefrontFormat.money(order.total, currency: order.currency))")
                            .font(GTRType.body(.subheadline))
                            .foregroundStyle(GTRColors.silverDim)
                        HStack(spacing: 6) {
                            Text(StorefrontFormat.fulfillment(order.fulfillmentMode))
                                .font(GTRType.label(.caption))
                            if order.activeDeliveryJobId != nil {
                                Text("Live track")
                                    .font(GTRType.label(.caption2))
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(GTRColors.primary.opacity(0.15), in: RoundedRectangle(cornerRadius: GTRRadius.sharp))
                            }
                        }
                    }
                }
            }

            Section("Returns and warranty") {
                ForEach(CustomerCaseKind.allCases) { kind in
                    Button("View \(kind.title.lowercased())") { Task { await loadCases(kind) } }
                        .disabled(caseBusy)
                }
                if let caseKind, caseActor != nil, caseActor == session.chatRetryActor {
                    Text(caseKind.title).font(GTRType.displaySemi(.headline))
                    if caseBusy { ProgressView() }
                    if let caseError { Text(caseError).foregroundStyle(GTRColors.silverDim) }
                    if !caseBusy && caseError == nil && cases.isEmpty {
                        Text("No visible cases recorded.").foregroundStyle(GTRColors.silverDim)
                    }
                    ForEach(cases) { row in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(row.statusLabel ?? "").font(GTRType.displaySemi(.subheadline))
                            Text("Reference: \(row.id.uuidString)").font(GTRType.label(.caption)).textSelection(.enabled)
                            if let invoice = orders.first(where: { $0.invoiceId == row.invoiceId })?.documentNumber {
                                Text(invoice).font(GTRType.label(.caption))
                            }
                            if let date = row.updatedDate {
                                Text("Updated: \(date.formatted(date: .abbreviated, time: .omitted))")
                                    .font(GTRType.body(.caption)).foregroundStyle(GTRColors.silverDim)
                            }
                        }
                    }
                    if caseHasMore {
                        Button("Load more cases") { Task { await loadCases(caseKind, more: true) } }
                            .disabled(caseBusy)
                    }
                }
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
            .task { await refresh() }
            .refreshable { await refresh() }
        }
    }

    private func loadCases(_ kind: CustomerCaseKind, more: Bool = false) async {
        // Only a local account-scope hint; the server authorizes every request.
        guard let actor = session.chatRetryActor, !caseBusy else { return }
        let prior = more && caseActor == actor && caseKind == kind && caseHasMore ? cases : []
        if more && prior.isEmpty { return }
        caseActor = actor
        caseKind = kind
        cases = prior
        caseBusy = true
        caseError = nil
        caseHasMore = false
        defer { caseBusy = false }
        do {
            let page = try await session.api.listCustomerCases(kind: kind, before: prior.last, limit: 25)
            guard session.chatRetryActor == actor else { cases = []; caseActor = nil; return }
            let combined = prior + page
            guard Set(combined.map(\.id)).count == combined.count else {
                throw StorefrontError.message("Case history changed")
            }
            cases = combined
            caseHasMore = page.count == 25
        } catch {
            guard session.chatRetryActor == actor else { cases = []; caseActor = nil; return }
            caseError = "Case history unavailable. Try refreshing."
            caseHasMore = !prior.isEmpty
        }
    }

    private func refresh() async {
        busy = true
        defer { busy = false }
        do {
            orders = try await session.api.listOrders()
            status = nil
        } catch {
            status = error.localizedDescription
        }
    }
}

struct OrderDetailScreen: View {
    @EnvironmentObject private var session: StorefrontSession
    let invoiceId: UUID
    @State private var order: CustomerOrder?
    @State private var status: String?
    @State private var trackToken = ""
    @State private var tokenNavActive = false
    @State private var cancelling = false

    var body: some View {
        List {
            if let order {
                Section("Order stages") {
                    let stages = orderStages(for: order)
                    ForEach(Array(stages.enumerated()), id: \.offset) { idx, stage in
                        HStack(spacing: 12) {
                            ZStack {
                                Circle()
                                    .fill(
                                        stage.state == .current
                                            ? GTRColors.primary
                                            : stage.state == .completed
                                                ? Color.primary
                                                : GTRColors.mist
                                    )
                                    .frame(width: 24, height: 24)
                                if stage.state == .completed {
                                    Image(systemName: "checkmark")
                                        .font(.system(size: 11, weight: .bold))
                                        .foregroundStyle(Color.white)
                                } else if stage.state == .current {
                                    Circle()
                                        .fill(Color.white)
                                        .frame(width: 8, height: 8)
                                } else {
                                    Text("\(idx + 1)")
                                        .font(GTRType.label(.caption2))
                                        .foregroundStyle(GTRColors.silverDim)
                                }
                            }
                            Text(stage.label)
                                .font(stage.state == .current ? GTRType.displaySemi(.subheadline) : GTRType.body(.subheadline))
                                .foregroundStyle(stage.state == .upcoming ? GTRColors.silverDim : .primary)
                            Spacer()
                            if stage.state == .current {
                                Text("Current stage")
                                    .font(GTRType.label(.caption2))
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 3)
                                    .foregroundStyle(GTRColors.primary)
                                    .background(GTRColors.primary.opacity(0.14), in: Capsule())
                            }
                        }
                    }
                }
                LabeledContent("Document", value: order.documentNumber ?? "—")
                LabeledContent("Status", value: order.status)
                LabeledContent("Fulfillment", value: StorefrontFormat.fulfillment(order.fulfillmentMode))
                LabeledContent("Currency", value: order.currency.rawValue)
                LabeledContent("FX rate", value: "\(order.exchangeRateApplied)")
                LabeledContent("Subtotal", value: StorefrontFormat.money(order.subtotal, currency: order.currency))
                LabeledContent("Total", value: StorefrontFormat.money(order.total, currency: order.currency))
                LabeledContent("Paid", value: StorefrontFormat.money(order.amountPaid, currency: order.currency))
                LabeledContent("Open", value: StorefrontFormat.money(order.amountOpen, currency: order.currency))
                if let pick = order.pickListStatus {
                    LabeledContent("Pick list", value: pick)
                }
                if let dn = order.deliveryNoteStatus {
                    LabeledContent("Delivery note", value: dn)
                }

                if canCancelUnpaidOrder(order) {
                    Section {
                        Button(cancelling ? "Cancelling…" : "Cancel unpaid order", role: .destructive) {
                            Task { await cancelUnpaid(order.invoiceId) }
                        }
                        .disabled(cancelling)
                    }
                }

                if order.offersLiveDeliveryTrack {
                    Section {
                        GTRSectionLabel(text: "Live delivery")
                        Text(
                            "Last point + ETA while out for delivery. No historical GPS trail."
                        )
                        .font(GTRType.body(.footnote))
                        .foregroundStyle(GTRColors.silverDim)

                        if let jobId = order.activeDeliveryJobId {
                            NavigationLink {
                                DeliveryTrackScreen(ref: .job(jobId))
                            } label: {
                                Label("Track active delivery", systemImage: "location.fill")
                            }
                        }

                        TextField("Share track token", text: $trackToken)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .font(GTRType.body())
                            .monospaced()

                        Button("Track with token") {
                            let trimmed = trackToken.trimmingCharacters(in: .whitespacesAndNewlines)
                            guard trimmed.count >= 8 else {
                                status = "Enter a valid track token (from your out-for-delivery message)."
                                return
                            }
                            status = nil
                            tokenNavActive = true
                        }
                    }
                }

                Section {
                    GTRSectionLabel(text: "Invoice id")
                    Text(order.invoiceId.uuidString)
                        .font(GTRType.label(.caption))
                        .monospaced()
                        .textSelection(.enabled)
                }
            } else if let status {
                Text(status)
                    .font(GTRType.body(.subheadline))
                    .foregroundStyle(GTRColors.silverDim)
            } else {
                ProgressView()
            }

            if let status, order != nil {
                Section {
                    Text(status)
                        .font(GTRType.body(.footnote))
                        .foregroundStyle(GTRColors.silverDim)
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(GTRColors.chalk)
        .navigationTitle("Order")
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(isPresented: $tokenNavActive) {
            DeliveryTrackScreen(
                ref: .token(trackToken.trimmingCharacters(in: .whitespacesAndNewlines))
            )
        }
        .task { await load() }
    }

    private enum StageState {
        case completed, current, upcoming
    }

    private struct OrderStageItem {
        let label: String
        let state: StageState
    }

    private func canCancelUnpaidOrder(_ order: CustomerOrder) -> Bool {
        ["awaiting_payment", "payment_pending", "payment_failed"].contains(order.status.lowercased())
            && order.amountPaid <= 0
    }

    private func cancelUnpaid(_ orderId: UUID) async {
        guard !cancelling else { return }
        cancelling = true
        defer { cancelling = false }
        do {
            _ = try await session.api.cancelCommerceOrder(orderId: orderId)
            if let reloaded = try? await session.api.getOrder(invoiceId: orderId) {
                order = reloaded
            } else {
                order?.status = "cancelled"
            }
            status = "Unpaid order cancelled."
        } catch {
            status = error.localizedDescription
        }
    }

    private func orderStages(for order: CustomerOrder) -> [OrderStageItem] {
        let s = order.status.lowercased()
        let pick = (order.pickListStatus ?? "").lowercased()
        let dn = (order.deliveryNoteStatus ?? "").lowercased()
        let isImmediate = order.fulfillmentMode == .immediate
        let isFailedOrCancelled = ["cancelled", "payment_failed"].contains(s)
        let confirmed = !isFailedOrCancelled && (order.amountOpen <= 0 || ["paid", "posted", "allocation_pending", "ready_for_pick", "picking", "packed", "ready_for_collection", "dispatch_ready", "dispatched", "delivered", "partially_fulfilled"].contains(s))
        let picked = !isFailedOrCancelled && (["packed", "ready_for_collection", "dispatch_ready", "dispatched", "delivered", "partially_fulfilled"].contains(s) || ["picked", "completed", "done"].contains(pick) || !dn.isEmpty)
        let readyOrOut = !isFailedOrCancelled && (order.activeDeliveryJobId != nil || ["ready_for_collection", "dispatch_ready", "dispatched", "delivered"].contains(s) || ["dispatched", "delivered", "completed", "submitted"].contains(dn))
        let finalDone = !isFailedOrCancelled && (s == "delivered" || dn == "delivered" || dn == "submitted")
        let currentIndex: Int = isFailedOrCancelled ? 0 : (finalDone ? 3 : (readyOrOut ? 2 : (picked || confirmed ? 1 : 0)))
        let labels = [
            "Order received",
            "Picked",
            isImmediate ? "Ready for counter pickup" : "Out for delivery",
            isImmediate ? "Collected" : "Delivered",
        ]
        return labels.enumerated().map { idx, label in
            let state: StageState = finalDone || idx < currentIndex ? .completed : (idx == currentIndex ? .current : .upcoming)
            return OrderStageItem(label: label, state: state)
        }
    }

    private func load() async {
        do {
            order = try await session.api.getOrder(invoiceId: invoiceId)
            status = nil
        } catch {
            status = error.localizedDescription
        }
    }
}

#Preview {
    NavigationStack {
        OrdersScreen()
    }
    .environmentObject(StorefrontSession(api: FakeStorefrontApi()))
}
