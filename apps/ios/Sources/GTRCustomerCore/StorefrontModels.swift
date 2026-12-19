import Foundation

/// Currency codes — matches `public.currency_code` (`USD` | `ZIG`).
public enum StorefrontCurrency: String, Sendable, Codable, CaseIterable {
    case USD
    case ZIG
}

/// Matches `public.fulfillment_mode`.
public enum FulfillmentMode: String, Sendable, Codable, CaseIterable {
    case immediate
    case dispatch
}

/// ContiPay / Paynow method enums used by create-intent RPCs (default `ecocash`).
public enum ContipayMethod: String, Sendable, Codable {
    case ecocash
    case visa
    case zimswitch
}

public enum PaynowMethod: String, Sendable, Codable {
    case ecocash
    case visa
}

public struct CollectionWarehouse: Identifiable, Sendable, Equatable {
    public let id: UUID
    public var code: String
    public var name: String
    public var isRemote: Bool
    public var collectionPoint: String?

    public init(
        id: UUID,
        code: String,
        name: String,
        isRemote: Bool = false,
        collectionPoint: String? = nil
    ) {
        self.id = id
        self.code = code
        self.name = name
        self.isRemote = isRemote
        self.collectionPoint = collectionPoint
    }
}

public struct CartSummary: Identifiable, Sendable, Equatable {
    public let id: UUID
    public var currency: StorefrontCurrency
    public var fulfillmentMode: FulfillmentMode
    public var exchangeRateApplied: Decimal
    public var lines: [CartLineSummary]
    public var warehouseId: UUID?
    public var checkoutOrderId: UUID?

    public init(
        id: UUID,
        currency: StorefrontCurrency,
        fulfillmentMode: FulfillmentMode,
        exchangeRateApplied: Decimal,
        lines: [CartLineSummary] = [],
        warehouseId: UUID? = nil,
        checkoutOrderId: UUID? = nil
    ) {
        self.id = id
        self.currency = currency
        self.fulfillmentMode = fulfillmentMode
        self.exchangeRateApplied = exchangeRateApplied
        self.lines = lines
        self.warehouseId = warehouseId
        self.checkoutOrderId = checkoutOrderId
    }
}

public struct CartLineSummary: Identifiable, Sendable, Equatable {
    public let id: UUID
    public var stockItemId: UUID
    public var oemPartNumber: String
    public var description: String?
    public var qty: Decimal
    public var unitPrice: Decimal
    public var currency: StorefrontCurrency
    public var imageUrl: String?
    public var isCoreDeposit: Bool

    public init(
        id: UUID,
        stockItemId: UUID,
        oemPartNumber: String,
        description: String? = nil,
        qty: Decimal,
        unitPrice: Decimal,
        currency: StorefrontCurrency,
        imageUrl: String? = nil,
        isCoreDeposit: Bool = false
    ) {
        self.id = id
        self.stockItemId = stockItemId
        self.oemPartNumber = oemPartNumber
        self.description = description
        self.qty = qty
        self.unitPrice = unitPrice
        self.currency = currency
        self.imageUrl = imageUrl
        self.isCoreDeposit = isCoreDeposit
    }
}

/// Customer-safe order payload from `get_customer_order` (no assignee/GPS trail).
public struct CustomerOrder: Identifiable, Sendable, Equatable {
    public var id: UUID { invoiceId }
    public let invoiceId: UUID
    public var documentNumber: String?
    public var docType: String
    public var status: String
    public var fulfillmentMode: FulfillmentMode
    public var currency: StorefrontCurrency
    public var exchangeRateApplied: Decimal
    public var subtotal: Decimal
    public var total: Decimal
    public var amountPaid: Decimal
    public var amountOpen: Decimal
    public var cartId: UUID?
    public var postedAt: Date?
    public var pickListStatus: String?
    public var deliveryNoteStatus: String?
    /// When present (RPC forward-compat / Fake), opens last-point track for active job.
    public var activeDeliveryJobId: UUID?

    public init(
        invoiceId: UUID,
        documentNumber: String? = nil,
        docType: String = "invoice",
        status: String,
        fulfillmentMode: FulfillmentMode = .immediate,
        currency: StorefrontCurrency = .USD,
        exchangeRateApplied: Decimal = 1,
        subtotal: Decimal = 0,
        total: Decimal = 0,
        amountPaid: Decimal = 0,
        amountOpen: Decimal = 0,
        cartId: UUID? = nil,
        postedAt: Date? = nil,
        pickListStatus: String? = nil,
        deliveryNoteStatus: String? = nil,
        activeDeliveryJobId: UUID? = nil
    ) {
        self.invoiceId = invoiceId
        self.documentNumber = documentNumber
        self.docType = docType
        self.status = status
        self.fulfillmentMode = fulfillmentMode
        self.currency = currency
        self.exchangeRateApplied = exchangeRateApplied
        self.subtotal = subtotal
        self.total = total
        self.amountPaid = amountPaid
        self.amountOpen = amountOpen
        self.cartId = cartId
        self.postedAt = postedAt
        self.pickListStatus = pickListStatus
        self.deliveryNoteStatus = deliveryNoteStatus
        self.activeDeliveryJobId = activeDeliveryJobId
    }

    /// Whether order UI should offer live last-point track entry.
    public var offersLiveDeliveryTrack: Bool {
        if activeDeliveryJobId != nil { return true }
        return fulfillmentMode == .dispatch
    }
}

/// Privacy-safe last point from `get_delivery_track_point` — never a historical trail.
public struct DeliveryTrackPoint: Sendable, Equatable, Identifiable {
    public var id: UUID { deliveryJobId }
    public let deliveryJobId: UUID
    public let lat: Double
    public let lng: Double
    public let recordedAt: Date
    public let etaAt: Date?
    public let etaSeconds: Int?
    public let status: String

    public init(
        deliveryJobId: UUID,
        lat: Double,
        lng: Double,
        recordedAt: Date,
        etaAt: Date? = nil,
        etaSeconds: Int? = nil,
        status: String = "dispatched"
    ) {
        self.deliveryJobId = deliveryJobId
        self.lat = lat
        self.lng = lng
        self.recordedAt = recordedAt
        self.etaAt = etaAt
        self.etaSeconds = etaSeconds
        self.status = status
    }
}

/// How to call `get_delivery_track_point` — job id (owner JWT) and/or share token.
public enum DeliveryTrackRef: Sendable, Equatable, Hashable, Identifiable {
    case job(UUID)
    case token(String)

    public var id: String {
        switch self {
        case .job(let id): return "job:\(id.uuidString)"
        case .token(let t): return "token:\(t)"
        }
    }

    public var jobId: UUID? {
        if case .job(let id) = self { return id }
        return nil
    }

    public var token: String? {
        if case .token(let t) = self { return t }
        return nil
    }
}

public struct GarageVehicle: Identifiable, Sendable, Equatable {
    public let id: UUID
    public var make: String?
    public var model: String?
    public var generation: String?
    public var engine: String?
    public var vin: String?
    public var isPrimary: Bool

    public init(
        id: UUID,
        make: String? = nil,
        model: String? = nil,
        generation: String? = nil,
        engine: String? = nil,
        vin: String? = nil,
        isPrimary: Bool = false
    ) {
        self.id = id
        self.make = make
        self.model = model
        self.generation = generation
        self.engine = engine
        self.vin = vin
        self.isPrimary = isPrimary
    }

    public var label: String {
        let parts = [make, model, generation, engine].compactMap { $0 }.filter { !$0.isEmpty }
        if !parts.isEmpty { return parts.joined(separator: " · ") }
        if let vin, !vin.isEmpty { return "VIN \(vin)" }
        return "Saved vehicle"
    }
}

public struct GarageVehicleInput: Sendable {
    public var id: UUID?
    public var make: String?
    public var model: String?
    public var generation: String?
    public var engine: String?
    public var vin: String?
    public var isPrimary: Bool

    public init(
        id: UUID? = nil,
        make: String? = nil,
        model: String? = nil,
        generation: String? = nil,
        engine: String? = nil,
        vin: String? = nil,
        isPrimary: Bool = false
    ) {
        self.id = id
        self.make = make
        self.model = model
        self.generation = generation
        self.engine = engine
        self.vin = vin
        self.isPrimary = isPrimary
    }
}

public enum DeliveryPaymentMethod: String, Sendable, CaseIterable, Identifiable {
    case prepay
    case cashOrCardOnDelivery = "cash_or_card_on_delivery"
    case cashOnDelivery = "cash_on_delivery"
    case cardOnDelivery = "card_on_delivery"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .prepay: return "Paynow"
        case .cashOrCardOnDelivery: return "Cash or card"
        case .cashOnDelivery: return "Cash"
        case .cardOnDelivery: return "Card (swipe machine)"
        }
    }

    public var hint: String {
        switch self {
        case .prepay: return "Pay online via Paynow (EcoCash, ZimSwitch, Visa, Mastercard)"
        case .cashOrCardOnDelivery: return "Pay USD cash or swipe (ZimSwitch / Visa / Mastercard) at the door"
        case .cashOnDelivery: return "Have the exact USD amount ready for the driver"
        case .cardOnDelivery: return "The driver brings a paired Zimbabwe bank swipe machine"
        }
    }
}

public enum PaymentRail: String, Sendable, CaseIterable, Identifiable {
    case contipay
    case paynow
    case ecocash

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .contipay: return "ContiPay"
        case .paynow: return "Paynow"
        case .ecocash: return "EcoCash direct"
        }
    }
}

/// Result of create-intent — shows intent id; checkout URL is stub redirect only (no PSP crypto).
public struct PaymentIntentResult: Sendable, Equatable {
    public let intentId: UUID
    public let rail: PaymentRail
    public let checkoutURL: URL?
    public let stubMessage: String

    public init(
        intentId: UUID,
        rail: PaymentRail,
        checkoutURL: URL? = nil,
        stubMessage: String = "Stub redirect — open checkout URL when edge returns one; settlement is webhook-only."
    ) {
        self.intentId = intentId
        self.rail = rail
        self.checkoutURL = checkoutURL
        self.stubMessage = stubMessage
    }
}

public enum StorefrontError: Error, LocalizedError, Sendable, Equatable {
    case notConfigured
    case notAuthenticated
    case message(String)

    public var errorDescription: String? {
        switch self {
        case .notConfigured:
            return "This app is not configured for this service."
        case .notAuthenticated:
            return "Please sign in to continue."
        case .message(let text):
            return text
        }
    }
}

// MARK: - Owner-scoped case history

public enum CustomerCaseKind: String, Sendable, CaseIterable, Identifiable {
    case returnCase = "return"
    case warranty

    public var id: String { rawValue }
    public var title: String { self == .returnCase ? "Returns" : "Warranty" }
}

public struct CustomerCaseSummary: Decodable, Sendable, Identifiable, Equatable {
    public let id: UUID
    public let kind: String
    public let status: String
    public let updatedAt: String
    public let invoiceId: UUID

    enum CodingKeys: String, CodingKey {
        case id, kind, status
        case updatedAt = "updated_at"
        case invoiceId = "invoice_id"
    }

    public var statusLabel: String? {
        switch (kind, status) {
        case ("return", "requested"): return "Requested — awaiting staff review"
        case ("return", "approved"): return "Approved — awaiting receipt"
        case ("return", "received"): return "Received"
        case ("return", "refund_pending"): return "Refund pending"
        case ("return", "completed"): return "Completed"
        case ("return", "cancelled"): return "Cancelled"
        case ("warranty", "open"): return "Open — awaiting review"
        case ("warranty", "approved"): return "Approved"
        case ("warranty", "closed"): return "Closed"
        case ("return", "rejected"), ("warranty", "rejected"): return "Rejected"
        default: return nil
        }
    }

    public var updatedDate: Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: updatedAt) { return date }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: updatedAt)
    }
}

func validateCustomerCases(_ rows: [CustomerCaseSummary], kind: CustomerCaseKind, limit: Int) throws -> [CustomerCaseSummary] {
    guard (1...50).contains(limit), rows.count <= limit, Set(rows.map(\.id)).count == rows.count,
          rows.allSatisfy({ $0.kind == kind.rawValue && $0.statusLabel != nil && $0.updatedDate != nil })
    else { throw StorefrontError.message("Case history response unavailable") }
    return rows
}

public struct CustomerReturnLineRequest: Sendable, Equatable {
    public let salesInvoiceLineId: UUID
    public let qty: Double

    public init(salesInvoiceLineId: UUID, qty: Double) {
        self.salesInvoiceLineId = salesInvoiceLineId
        self.qty = qty
    }
}

public enum CustomerReturnAbandonResult: Sendable, Equatable {
    case abandoned
    case confirmed(caseId: UUID)
}

func validateCustomerReturnLines(_ lines: [CustomerReturnLineRequest]) throws -> [CustomerReturnLineRequest] {
    guard (1...50).contains(lines.count),
          Set(lines.map(\.salesInvoiceLineId)).count == lines.count,
          lines.allSatisfy({ line in
              line.qty.isFinite && line.qty > 0 && line.qty <= 1_000_000_000 &&
                  abs((line.qty * 1000).rounded() - line.qty * 1000) < 1e-6
          })
    else {
        throw StorefrontError.message("Invalid return lines")
    }
    return lines
}

// MARK: - Live chat (matches packages/shared chat types)

/// Matches `chat_thread_kind`.
public enum ChatThreadKind: String, Sendable, Codable, CaseIterable, Identifiable {
    case support
    case parts

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .support: return "Support"
        case .parts: return "Parts"
        }
    }
}

/// Matches `chat_thread_status`.
public enum ChatThreadStatus: String, Sendable, Codable {
    case open
    case assigned
    case closed
}

/// Matches `chat_sender_kind`.
public enum ChatSenderKind: String, Sendable, Codable {
    case customer
    case staff
    case system
}

public struct ChatThread: Identifiable, Sendable, Equatable {
    public let id: UUID
    public var customerUserId: UUID?
    public var kind: ChatThreadKind
    public var status: ChatThreadStatus
    public var subject: String?
    public var lastMessageAt: Date?
    public var createdAt: Date?

    public init(
        id: UUID,
        customerUserId: UUID? = nil,
        kind: ChatThreadKind = .support,
        status: ChatThreadStatus = .open,
        subject: String? = nil,
        lastMessageAt: Date? = nil,
        createdAt: Date? = nil
    ) {
        self.id = id
        self.customerUserId = customerUserId
        self.kind = kind
        self.status = status
        self.subject = subject
        self.lastMessageAt = lastMessageAt
        self.createdAt = createdAt
    }

    public var preview: String {
        let sub = subject?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !sub.isEmpty { return sub }
        return kind == .parts ? "Parts inquiry" : "Support"
    }
}

public struct WhatsAppCustomerLink: Decodable, Sendable {
    public let state: String
    public let contactSuffix: String?
    public let expiresAt: String?

    enum CodingKeys: String, CodingKey {
        case state
        case contactSuffix = "contact_suffix"
        case expiresAt = "expires_at"
    }
}

public struct WhatsAppLinkChallenge: Decodable, Sendable {
    public let code: String

    enum CodingKeys: String, CodingKey { case code }
}

public struct WhatsAppHistoryMessage: Decodable, Sendable, Equatable {
    public let receivedAt: Date
    public let text: String
    public let direction: String

    enum CodingKeys: String, CodingKey {
        case receivedAt = "occurred_at"
        case text = "message_text"
        case direction
    }
}

public struct ChatMessage: Identifiable, Sendable, Equatable {
    public let id: UUID
    public var threadId: UUID
    public var senderUserId: UUID?
    public var senderKind: ChatSenderKind
    public var body: String
    public var createdAt: Date

    public init(
        id: UUID,
        threadId: UUID,
        senderUserId: UUID? = nil,
        senderKind: ChatSenderKind,
        body: String,
        createdAt: Date = Date()
    ) {
        self.id = id
        self.threadId = threadId
        self.senderUserId = senderUserId
        self.senderKind = senderKind
        self.body = body
        self.createdAt = createdAt
    }
}

public struct StartChatThreadInput: Sendable {
    public var kind: ChatThreadKind
    public var subject: String?
    public var body: String?

    public init(
        kind: ChatThreadKind = .support,
        subject: String? = nil,
        body: String? = nil
    ) {
        self.kind = kind
        self.subject = subject
        self.body = body
    }
}

// MARK: - Wishlist / Compare / Reviews (shop ops)

/// Soft cap matching `_customer_compare_max_items()`.
public let maxCompareItems = 8

public struct WishlistItem: Identifiable, Sendable, Equatable {
    public let id: UUID
    public var stockItemId: UUID
    public var oemPartNumber: String
    public var description: String?
    public var notifyWhenInStock: Bool
    public var createdAt: Date?

    public init(
        id: UUID,
        stockItemId: UUID,
        oemPartNumber: String,
        description: String? = nil,
        notifyWhenInStock: Bool = false,
        createdAt: Date? = nil
    ) {
        self.id = id
        self.stockItemId = stockItemId
        self.oemPartNumber = oemPartNumber
        self.description = description
        self.notifyWhenInStock = notifyWhenInStock
        self.createdAt = createdAt
    }

    public var label: String {
        if let description, !description.isEmpty {
            return CustomerCatalogPresentation.productName(description, identifier: oemPartNumber)
        }
        return "Spare part"
    }
}

public struct CompareItem: Identifiable, Sendable, Equatable {
    public let id: UUID
    public var stockItemId: UUID
    public var oemPartNumber: String
    public var description: String?
    public var createdAt: Date?

    public init(
        id: UUID,
        stockItemId: UUID,
        oemPartNumber: String,
        description: String? = nil,
        createdAt: Date? = nil
    ) {
        self.id = id
        self.stockItemId = stockItemId
        self.oemPartNumber = oemPartNumber
        self.description = description
        self.createdAt = createdAt
    }
}

public enum ProductReviewStatus: String, Sendable, Codable, CaseIterable {
    case pending
    case approved
    case rejected
}

public struct ProductReview: Identifiable, Sendable, Equatable {
    public let id: UUID
    public var stockItemId: UUID
    public var oemPartNumber: String?
    public var description: String?
    public var rating: Int
    public var body: String
    public var status: ProductReviewStatus
    public var createdAt: Date?

    public init(
        id: UUID,
        stockItemId: UUID,
        oemPartNumber: String? = nil,
        description: String? = nil,
        rating: Int,
        body: String = "",
        status: ProductReviewStatus = .pending,
        createdAt: Date? = nil
    ) {
        self.id = id
        self.stockItemId = stockItemId
        self.oemPartNumber = oemPartNumber
        self.description = description
        self.rating = rating
        self.body = body
        self.status = status
        self.createdAt = createdAt
    }

    public var label: String {
        let oem = oemPartNumber ?? "Part"
        if let description, !description.isEmpty {
            return CustomerCatalogPresentation.productName(description, identifier: oem)
        }
        return "Spare part"
    }
}

public struct ProductReviewStats: Sendable, Equatable {
    public var stockItemId: UUID
    public var avgRating: Decimal
    public var reviewCount: Int

    public init(stockItemId: UUID, avgRating: Decimal, reviewCount: Int) {
        self.stockItemId = stockItemId
        self.avgRating = avgRating
        self.reviewCount = reviewCount
    }
}

public struct ReviewPhotoUpload: Sendable {
    public var data: Data
    public var fileExtension: String
    public var contentType: String

    public init(data: Data, fileExtension: String = "jpg", contentType: String = "image/jpeg") {
        self.data = data
        self.fileExtension = fileExtension
        self.contentType = contentType
    }
}

// MARK: - Catalog (search / browse / PDP)

/// Mirrors web `SearchMode` / `search_catalog` p_mode.
public enum CatalogSearchMode: String, Sendable, CaseIterable, Identifiable {
    case part
    case vin
    case model
    case pnc

    public var id: String { rawValue }

    public var label: String { rawValue.uppercased() }
}

/// Mirrors web catalog stock badge.
public enum CatalogStockState: String, Sendable {
    case inStock = "in_stock"
    case low
    case backorder

    public var label: String {
        switch self {
        case .inStock: return "In stock"
        case .low: return "Low stock"
        case .backorder: return "Backorder"
        }
    }
}

public struct CatalogPartHit: Identifiable, Sendable, Equatable {
    public var id: String { oemPartNumber.uppercased() }
    public let oemPartNumber: String
    public let pncCode: String?
    public let categoryName: String?
    public let subcategoryName: String?
    public let chassisCode: String?
    public let engineCode: String?

    public init(
        oemPartNumber: String,
        pncCode: String? = nil,
        categoryName: String? = nil,
        subcategoryName: String? = nil,
        chassisCode: String? = nil,
        engineCode: String? = nil
    ) {
        self.oemPartNumber = oemPartNumber
        self.pncCode = pncCode
        self.categoryName = categoryName
        self.subcategoryName = subcategoryName
        self.chassisCode = chassisCode
        self.engineCode = engineCode
    }
}

public struct SearchCatalogResponse: Sendable, Equatable {
    public let mode: CatalogSearchMode
    public let query: String
    public let parts: [CatalogPartHit]
    /// `meili` when Edge proxy succeeded; `fts` on Postgres fallback.
    public let backend: String?
    /// Meili facet counts when available.
    public let facetDistribution: [String: [String: Int]]

    public init(
        mode: CatalogSearchMode,
        query: String,
        parts: [CatalogPartHit],
        backend: String? = nil,
        facetDistribution: [String: [String: Int]] = [:]
    ) {
        self.mode = mode
        self.query = query
        self.parts = parts
        self.backend = backend
        self.facetDistribution = facetDistribution
    }
}

public struct CatalogListItem: Identifiable, Sendable, Equatable {
    public var id: String { stockItemId.uuidString }
    public let stockItemId: UUID
    public let oem: String
    public let name: String
    public let stock: CatalogStockState
    public let usd: Decimal?
    public let category: String?
    public let imageUrl: String?

    public init(
        stockItemId: UUID,
        oem: String,
        name: String,
        stock: CatalogStockState,
        usd: Decimal?,
        category: String? = nil,
        imageUrl: String? = nil
    ) {
        self.stockItemId = stockItemId
        self.oem = oem
        self.name = name
        self.stock = stock
        self.usd = usd
        self.category = category
        self.imageUrl = imageUrl
    }
}

public struct StorefrontCarouselSlide: Identifiable, Sendable, Equatable {
    public var id: UUID { stockItemId }
    public let stockItemId: UUID
    public let oem: String?
    public let name: String
    public let caption: String?
    public let imageUrl: String?
    public let usd: Decimal?
    public let stock: CatalogStockState
    public let discountDescription: String?

    public init(
        stockItemId: UUID,
        oem: String? = nil,
        name: String,
        caption: String? = nil,
        imageUrl: String? = nil,
        usd: Decimal? = nil,
        stock: CatalogStockState = .inStock,
        discountDescription: String? = nil
    ) {
        self.stockItemId = stockItemId
        self.oem = oem
        self.name = name
        self.caption = caption
        self.imageUrl = imageUrl
        self.usd = usd
        self.stock = stock
        self.discountDescription = discountDescription
    }
}

public struct StorefrontHomeRails: Sendable, Equatable {
    public let featured: [CatalogListItem]
    public let movers: [CatalogListItem]
    public let newest: [CatalogListItem]

    public init(
        featured: [CatalogListItem] = [],
        movers: [CatalogListItem] = [],
        newest: [CatalogListItem] = []
    ) {
        self.featured = featured
        self.movers = movers
        self.newest = newest
    }
}

public struct CatalogBrowseResult: Sendable, Equatable {
    public let items: [CatalogListItem]
    public let categories: [String]

    public init(items: [CatalogListItem], categories: [String] = []) {
        self.items = items
        self.categories = categories
    }
}

/// PDP subset aligned with web `CatalogProduct`.
public struct CatalogProduct: Identifiable, Sendable, Equatable {
    public var id: String { stockItemId.uuidString }
    public let stockItemId: UUID
    public let baseUomId: UUID
    public let oem: String
    public let name: String
    public let brand: String?
    public let category: String?
    public let usd: Decimal?
    public let stock: CatalogStockState
    public let coreCharge: Decimal
    public let fitmentLines: [String]
    public let imageUrls: [String]
    public let diagramUrl: String?
    public let specs: [String]
    public let replaces: [String]

    public init(
        stockItemId: UUID,
        baseUomId: UUID,
        oem: String,
        name: String,
        brand: String? = nil,
        category: String? = nil,
        usd: Decimal?,
        stock: CatalogStockState,
        coreCharge: Decimal = 0,
        fitmentLines: [String] = [],
        imageUrls: [String] = [],
        diagramUrl: String? = nil,
        specs: [String] = [],
        replaces: [String] = []
    ) {
        self.stockItemId = stockItemId
        self.baseUomId = baseUomId
        self.oem = oem
        self.name = name
        self.brand = brand
        self.category = category
        self.usd = usd
        self.stock = stock
        self.coreCharge = coreCharge
        self.fitmentLines = fitmentLines
        self.imageUrls = imageUrls
        self.diagramUrl = diagramUrl
        self.specs = specs
        self.replaces = replaces
    }
}

public extension CatalogProduct {
    /// Rich expandable PDP copy — name + metadata when present.
    var descriptionText: String {
        var lines: [String] = [CustomerCatalogPresentation.productName(name, identifier: oem)]
        if let brand = brand?.trimmingCharacters(in: .whitespacesAndNewlines), !brand.isEmpty {
            lines.append("Brand: \(brand)")
        }
        if let category, let curated = CatalogCategoryFilter.resolve(category) {
            lines.append("Category: \(curated.parent.label)")
        }
        return lines.joined(separator: "\n")
    }
}

// MARK: - Profile (mirrors web profile-form + Android ProfileModels)

public struct UserProfile: Sendable, Equatable {
    public let id: UUID
    public var fullName: String?

    public init(id: UUID, fullName: String? = nil) {
        self.id = id
        self.fullName = fullName
    }
}

public struct CustomerProfile: Sendable, Equatable {
    public let id: UUID
    public var displayName: String?
    public var email: String?
    public var phoneE164: String?
    public var whatsappE164: String?
    public var smsReceipts: Bool
    public var emailReceipts: Bool
    public var whatsappReceipts: Bool
    public var marketingOptIn: Bool
    public var lastPromoAt: String?

    public init(
        id: UUID,
        displayName: String? = nil,
        email: String? = nil,
        phoneE164: String? = nil,
        whatsappE164: String? = nil,
        smsReceipts: Bool = false,
        emailReceipts: Bool = false,
        whatsappReceipts: Bool = false,
        marketingOptIn: Bool = false,
        lastPromoAt: String? = nil
    ) {
        self.id = id
        self.displayName = displayName
        self.email = email
        self.phoneE164 = phoneE164
        self.whatsappE164 = whatsappE164
        self.smsReceipts = smsReceipts
        self.emailReceipts = emailReceipts
        self.whatsappReceipts = whatsappReceipts
        self.marketingOptIn = marketingOptIn
        self.lastPromoAt = lastPromoAt
    }
}

public enum PreferredReceiptChannel: String, Sendable, CaseIterable {
    case whatsapp, sms, email

    public var label: String {
        switch self {
        case .whatsapp: return "WhatsApp"
        case .sms: return "SMS"
        case .email: return "Email"
        }
    }
}

public struct CustomerContactPatch: Sendable {
    public var displayName: String?
    public var email: String?
    public var phoneE164: String?
    public var whatsappE164: String?
    public var smsReceipts: Bool?
    public var emailReceipts: Bool?
    public var whatsappReceipts: Bool?

    public init(
        displayName: String? = nil,
        email: String? = nil,
        phoneE164: String? = nil,
        whatsappE164: String? = nil,
        smsReceipts: Bool? = nil,
        emailReceipts: Bool? = nil,
        whatsappReceipts: Bool? = nil
    ) {
        self.displayName = displayName
        self.email = email
        self.phoneE164 = phoneE164
        self.whatsappE164 = whatsappE164
        self.smsReceipts = smsReceipts
        self.emailReceipts = emailReceipts
        self.whatsappReceipts = whatsappReceipts
    }
}

// MARK: - Loyalty / returns / kits

public struct LoyaltyBalance: Sendable, Equatable {
    public let customerId: UUID
    public let pointsBalance: Double
    public let currency: String
    public let liabilityPerPoint: Double
    public let estimatedLiability: Double

    public init(
        customerId: UUID,
        pointsBalance: Double,
        currency: String = "USD",
        liabilityPerPoint: Double = 0,
        estimatedLiability: Double = 0
    ) {
        self.customerId = customerId
        self.pointsBalance = pointsBalance
        self.currency = currency
        self.liabilityPerPoint = liabilityPerPoint
        self.estimatedLiability = estimatedLiability
    }
}

public struct ReturnCreditNoteLine: Sendable, Equatable {
    public let stockItemId: UUID
    public let uomId: UUID
    public let qty: Decimal

    public init(stockItemId: UUID, uomId: UUID, qty: Decimal) {
        self.stockItemId = stockItemId
        self.uomId = uomId
        self.qty = qty
    }
}

public struct InvoiceLineSummary: Identifiable, Sendable, Equatable {
    public let id: UUID
    public let stockItemId: UUID
    public let uomId: UUID
    public let qty: Decimal
    public let oemPartNumber: String?
    public let description: String?

    public init(
        id: UUID,
        stockItemId: UUID,
        uomId: UUID,
        qty: Decimal,
        oemPartNumber: String? = nil,
        description: String? = nil
    ) {
        self.id = id
        self.stockItemId = stockItemId
        self.uomId = uomId
        self.qty = qty
        self.oemPartNumber = oemPartNumber
        self.description = description
    }
}

public struct KitComponent: Sendable, Equatable {
    public let oem: String
    public let name: String
    public let qty: Double

    public init(oem: String, name: String, qty: Double) {
        self.oem = oem
        self.name = name
        self.qty = qty
    }
}

public struct KitListItem: Identifiable, Sendable, Equatable {
    public var id: String { kitId.uuidString }
    public let kitId: UUID
    public let stockItemId: UUID
    public let oem: String
    public let name: String
    public let sellMode: String
    public let components: [KitComponent]

    public init(
        kitId: UUID,
        stockItemId: UUID,
        oem: String,
        name: String,
        sellMode: String,
        components: [KitComponent] = []
    ) {
        self.kitId = kitId
        self.stockItemId = stockItemId
        self.oem = oem
        self.name = name
        self.sellMode = sellMode
        self.components = components
    }
}

public func catalogStockState(qty: Double, reorderPoint: Double?) -> CatalogStockState {
    if qty <= 0 { return .backorder }
    if let reorderPoint, qty <= reorderPoint { return .low }
    return .inStock
}

/// Own-row shipping address — mirrors `customer_addresses` + Android `CustomerAddress`.
public struct CustomerAddress: Identifiable, Sendable, Equatable {
    public let id: UUID
    public var label: String
    public var line1: String
    public var line2: String?
    public var city: String?
    public var province: String?
    public var postalCode: String?
    public var country: String
    public var isDefault: Bool
    public var createdAt: Date?
    public var updatedAt: Date?

    public init(
        id: UUID,
        label: String = "",
        line1: String,
        line2: String? = nil,
        city: String? = nil,
        province: String? = nil,
        postalCode: String? = nil,
        country: String = "Zimbabwe",
        isDefault: Bool = false,
        createdAt: Date? = nil,
        updatedAt: Date? = nil
    ) {
        self.id = id
        self.label = label
        self.line1 = line1
        self.line2 = line2
        self.city = city
        self.province = province
        self.postalCode = postalCode
        self.country = country
        self.isDefault = isDefault
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    public var summaryLabel: String {
        let parts = [label.isEmpty ? nil : label, line1, city, province].compactMap { $0 }
        return parts.isEmpty ? id.uuidString : parts.joined(separator: " · ")
    }

    public var geoLatLng: (lat: Double, lng: Double)? {
        AddressGeo.parse(line2)
    }
}

public struct CustomerAddressInput: Sendable {
    public var id: UUID?
    public var label: String
    public var line1: String
    public var line2: String?
    public var city: String?
    public var province: String?
    public var postalCode: String?
    public var country: String
    public var isDefault: Bool
    public var latitude: Double?
    public var longitude: Double?

    public init(
        id: UUID? = nil,
        label: String = "",
        line1: String,
        line2: String? = nil,
        city: String? = nil,
        province: String? = nil,
        postalCode: String? = nil,
        country: String = "Zimbabwe",
        isDefault: Bool = false,
        latitude: Double? = nil,
        longitude: Double? = nil
    ) {
        self.id = id
        self.label = label
        self.line1 = line1
        self.line2 = line2
        self.city = city
        self.province = province
        self.postalCode = postalCode
        self.country = country
        self.isDefault = isDefault
        self.latitude = latitude
        self.longitude = longitude
    }
}

/// Encode/decode map coordinates in `customer_addresses.line2` until a geo migration lands.
public enum AddressGeo {
    private static let pattern = #/#gtr_geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/#

    public static func parse(_ line2: String?) -> (lat: Double, lng: Double)? {
        guard let line2, let match = line2.firstMatch(of: pattern) else { return nil }
        guard let lat = Double(match.1), let lng = Double(match.2) else { return nil }
        guard (-90 ... 90).contains(lat), (-180 ... 180).contains(lng) else { return nil }
        return (lat, lng)
    }

    public static func strip(_ line2: String?) -> String? {
        guard let raw = line2?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return nil
        }
        let cleaned = raw.replacing(pattern, with: "")
            .split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
            .joined(separator: "\n")
        return cleaned.isEmpty ? nil : cleaned
    }

    public static func embed(line2: String?, latitude: Double?, longitude: Double?) -> String? {
        let base = strip(line2)
        guard let latitude, let longitude else { return base }
        precondition((-90 ... 90).contains(latitude) && (-180 ... 180).contains(longitude))
        let marker = "#gtr_geo:\(latitude),\(longitude)"
        if let base, !base.isEmpty { return "\(base)\n\(marker)" }
        return marker
    }
}


/// Customer presentation policy: technical identities stay internal to matching/RPCs.
public enum CustomerCatalogPresentation {
    public static func productName(_ description: String?, identifier: String?) -> String {
        var name = description?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if let identifier, !identifier.isEmpty {
            name = name.replacingOccurrences(of: identifier, with: "", options: .caseInsensitive)
        }
        name = name.trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: " ·,;:|-/()")))
        return name.isEmpty ? "Spare part" : name
    }

    public static func fitmentMessage(lines: [String], generation: String?, engine: String?) -> String {
        let required = [generation, engine].compactMap { $0?.uppercased().trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        guard !required.isEmpty else { return "Select your vehicle to check fitment." }
        let matched = lines.contains { line in
            let tokens = Set(line.uppercased().components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty })
            return required.allSatisfy { tokens.contains($0) }
        }
        return matched ? "Fits your selected vehicle." : "Fitment is not yet confirmed for your vehicle."
    }
}

public struct SharedCustomerQuotation: Identifiable, Decodable, Sendable {
    public let id: UUID
    public let number: String
    public let currency: String
    public let total: String
    public let validUntil: String?
    public let status: String

    enum CodingKeys: String, CodingKey {
        case id, number, currency, total, status
        case validUntil = "valid_until"
    }
}
