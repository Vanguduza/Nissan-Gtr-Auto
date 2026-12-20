import SwiftUI

/// Home / Categories / Newest / PDP — inline typeahead stays on Home (no discarded search page).
struct CatalogScreen: View {
    @EnvironmentObject private var session: StorefrontSession
    @Binding var initialOem: String?
    @Binding var categorySeed: String?
    @Binding var categorySeedToken: UUID
    var onCartChanged: (() -> Void)? = nil

    private enum Route: Equatable {
        case home
        case categories
        case models
        case newest
        case categoryPlp
        case product
        case pdpReviews
    }

    @State private var route: Route = .home
    @State private var query = ""
    @State private var browseItems: [CatalogListItem] = []
    @State private var carouselSlides: [StorefrontCarouselSlide] = []
    @State private var popularRail: [CatalogListItem] = []
    @State private var newestRail: [CatalogListItem] = []
    @State private var activeCategory: String?
    @State private var product: CatalogProduct?
    @State private var selectedGalleryKey = ""
    @State private var selectedGalleryIndex = 0
    @State private var filterState = ShopFilterState()
    @State private var sortOption = ShopSortOption.relevance
    @State private var facetChips: [(String, String)] = []
    @State private var searchBackend: String?
    @State private var qty = "1"
    @State private var busy = false
    @State private var status: String?
    @State private var error: String?
    @State private var suggestions: [SearchSuggestion] = []
    @State private var showSuggestions = false
    @State private var searchTask: Task<Void, Never>?
    @State private var routeBeforeProduct: Route = .home
    @State private var reviewStats: ProductReviewStats?
    @State private var vehicleRows: [VehicleMasterRow] = []
    @State private var selectedFitment: SelectedFitmentVehicle?
    @State private var garagePrimary: GarageVehicle?
    @State private var vehicleBusy = false
    @State private var vehicleError: String?

    private var fitmentBarLabel: String {
        if let selectedFitment {
            let label = selectedFitment.compactLabel
            if !label.isEmpty { return label }
        }
        if let g = garagePrimary {
            let parts = [g.model, g.generation, g.engine].compactMap { $0 }.filter { !$0.isEmpty }
            if !parts.isEmpty { return parts.joined(separator: " · ") }
            if let vin = g.vin, !vin.isEmpty { return "VIN \(vin)" }
        }
        return "No vehicle selected"
    }

    private let homeBanners = [
        "Genuine Nissan parts · Harare counter & nationwide dispatch",
        "Click & Collect same day at the Harare counter",
        "ZiG settlement available at checkout",
    ]

    private let categories = [
        "Brakes", "Filters", "Engine", "Suspension", "Electrical", "Cooling", "Body", "Drivetrain",
    ]

    init(
        initialOem: Binding<String?>,
        categorySeed: Binding<String?> = .constant(nil),
        categorySeedToken: Binding<UUID> = .constant(UUID()),
        onCartChanged: (() -> Void)? = nil
    ) {
        _initialOem = initialOem
        _categorySeed = categorySeed
        _categorySeedToken = categorySeedToken
        self.onCartChanged = onCartChanged
    }

    var body: some View {
        Group {
            switch route {
            case .home:
                homeBody
            case .categories:
                categoriesBody
            case .models:
                AllModelsScreen(
                    vehicleRows: vehicleRows,
                    onBack: { route = .home },
                    onSelectModel: { modelName in
                        Task { await selectModelFromDirectory(modelName) }
                    }
                )
            case .newest:
                newestBody
            case .categoryPlp:
                categoryPlpBody
            case .product:
                if let product {
                    productBody(product)
                } else {
                    ProgressView()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(GTRColors.chalk)
                }
            case .pdpReviews:
                if let product {
                    PdpReviewsScreen(
                        oem: product.oem,
                        stockItemId: product.stockItemId,
                        onBack: { route = .product }
                    )
                }
            }
        }
        .background(GTRColors.chalk.ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await refreshBrowse()
            await session.refreshWishlist()
            await loadVehicleCatalog()
        }
        .task(id: initialOem) {
            guard let oem = initialOem?.trimmingCharacters(in: .whitespacesAndNewlines), !oem.isEmpty else {
                return
            }
            await openProduct(oem)
            initialOem = nil
        }
        .task(id: categorySeedToken) {
            guard let seed = categorySeed?.trimmingCharacters(in: .whitespacesAndNewlines), !seed.isEmpty else {
                return
            }
            await applyCategoryFilter(seed)
            categorySeed = nil
        }
        .onChange(of: query) { _, newValue in
            scheduleSuggestions(for: newValue)
        }

    }

    // MARK: - Home

    private var homeBody: some View {
        ShopTabBody {
            VStack(alignment: .leading, spacing: 8) {
                inlineSearchField
                if showSuggestions && query.trimmingCharacters(in: .whitespacesAndNewlines).count >= 2 {
                    suggestionPopup
                }
                Text("Shopping for · \(fitmentBarLabel)")
                    .font(GTRType.label(.caption2))
                    .foregroundStyle(GTRColors.silverDim)
                    .lineLimit(1)
                VehicleSelectorSection(
                    vehicleRows: vehicleRows,
                    confirmedVehicle: selectedFitment, busy: vehicleBusy,
                    error: vehicleError,
                    onConfirmCascade: { maker, model, generation, engine in
                        Task { await confirmCascade(maker: maker, model: model, generation: generation, engine: engine) }
                    },
                    onConfirmVin: { vin in
                        Task { await confirmVin(vin) }
                    },
                    onClear: {
                        selectedFitment = nil
                        vehicleError = nil
                    }
                )
                if let activeCategory {
                    Button("Filtered: \(activeCategory) · Clear") {
                        Task { await applyCategoryFilter(nil) }
                    }
                    .font(GTRType.label(.caption))
                    .foregroundStyle(GTRColors.primary)
                }
            }

            ShopBannerCarousel(banners: homeBanners)

            if !carouselSlides.isEmpty {
                StorefrontCarouselRailView(slides: carouselSlides) { slide in
                    let target = slide.oem ?? slide.stockItemId.uuidString
                    Task { await openProduct(target) }
                }
            }

            let shopModels = Array(VehicleArtworkCatalog.buildShopByModels(vehicleRows, excludeGtr: true).prefix(12))
            if !shopModels.isEmpty {
                ShopByModelRailView(
                    models: shopModels,
                    onSelectModel: { modelName in
                        Task { await selectModelFromDirectory(modelName) }
                    },
                    onSeeAllModels: { route = .models }
                )
            }

            ShopMerchTitleRow(
                title: "Categories",
                actionLabel: "See all",
                onAction: { route = .categories }
            )
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 4) {
                    ForEach(categories, id: \.self) { cat in
                        ShopCategoryBox(label: cat) {
                            Task { await applyCategoryFilter(cat) }
                        }
                    }
                }
            }

            productRail(
                title: "Newest products",
                items: newestItems,
                action: { route = .newest }
            )

            productRail(
                title: "Most sale",
                items: popularItems,
                action: { route = .newest }
            )

            if let error {
                Text(error)
                    .font(GTRType.body(.footnote))
                    .foregroundStyle(GTRColors.primary)
            }
            if let status {
                Text(status)
                    .font(GTRType.body(.footnote))
                    .foregroundStyle(GTRColors.silverDim)
            }
        }
    }

    private var inlineSearchField: some View {
        ShopSearchBar(placeholder: "Search products", text: $query)
    }

    private var suggestionPopup: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let searchBackend {
                Text("Search via \(searchBackend == "meili" ? "Meili" : "catalog FTS")")
                    .font(GTRType.label(.caption2))
                    .foregroundStyle(GTRColors.silverDim)
                    .padding(.horizontal, 12)
                    .padding(.top, 6)
            }
            if !facetChips.isEmpty {
                Text("Facets")
                    .font(GTRType.label(.caption))
                    .foregroundStyle(GTRColors.silverDim)
                    .padding(.horizontal, 12)
                    .padding(.top, 4)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(Array(facetChips.enumerated()), id: \.offset) { _, chip in
                            Button(chip.1) {
                                Task { await selectSuggestion(SearchSuggestion(kind: .category, title: chip.1, filterQuery: chip.1)) }
                            }
                            .buttonStyle(.bordered)
                            .tint(GTRColors.primary)
                            .font(GTRType.label(.caption2))
                        }
                    }
                    .padding(.horizontal, 8)
                }
                Divider().overlay(GTRColors.mist)
            }
            if suggestions.isEmpty && !busy {
                Text("No matches")
                    .font(GTRType.body(.caption))
                    .foregroundStyle(GTRColors.silverDim)
                    .padding(12)
            }
            ForEach(SuggestKind.allCases, id: \.self) { kind in
                let rows = suggestions.filter { $0.kind == kind }
                if !rows.isEmpty {
                    Text(kind.label)
                        .font(GTRType.label(.caption))
                        .foregroundStyle(GTRColors.silverDim)
                        .padding(.horizontal, 12)
                        .padding(.top, 8)
                    ForEach(rows) { row in
                        Button {
                            Task { await selectSuggestion(row) }
                        } label: {
                            HStack {
                                Image(systemName: kind.systemImage)
                                    .foregroundStyle(GTRColors.primary)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(row.title)
                                        .font(GTRType.body(.callout))
                                        .foregroundStyle(GTRColors.steel)
                                    if let sub = row.subtitle {
                                        Text(sub)
                                            .font(GTRType.body(.caption2))
                                            .foregroundStyle(GTRColors.silverDim)
                                    }
                                }
                                Spacer()
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                        }
                        .buttonStyle(.plain)
                        Divider().overlay(GTRColors.mist)
                    }
                }
            }
        }
        .background(
            RoundedRectangle(cornerRadius: GTRRadius.sharp)
                .stroke(GTRColors.mist, lineWidth: 1)
                .background(Color.white, in: RoundedRectangle(cornerRadius: GTRRadius.sharp))
        )
        .frame(maxHeight: 280)
    }

    // MARK: - Categories / Newest

    private var categoriesBody: some View {
        ShopDefaultScreen(title: "Categories", subtitle: nil, onBack: { route = .home }) {
            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 12) {
                ForEach(categories, id: \.self) { cat in
                    Button {
                        Task { await applyCategoryFilter(cat) }
                    } label: {
                        VStack(spacing: 12) {
                            RoundedRectangle(cornerRadius: GTRRadius.control)
                                .fill(GTRColors.mist)
                                .frame(height: 100)
                                .overlay {
                                    Image(systemName: categorySymbol(cat))
                                        .font(.system(size: 36))
                                        .foregroundStyle(GTRColors.steel)
                                }
                            Text(cat)
                                .font(GTRType.displaySemi(.headline))
                                .foregroundStyle(GTRColors.steel)
                        }
                        .padding(8)
                        .background(Color.white, in: RoundedRectangle(cornerRadius: GTRRadius.control))
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(16)
        }
    }

    private var newestBody: some View {
        ShopDefaultScreen(
            title: "Newest products",
            subtitle: nil,
            onBack: { route = .home },
            scrollable: true
        ) {
            if browseItems.isEmpty {
                ShopHonestEmpty(
                    title: "No recent parts yet",
                    bodyText: "No stock rows yet. Reload the catalog SoR if the shop is empty across categories."
                )
            } else {
                LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 8) {
                    ForEach(browseItems) { item in
                        ShopProductCard(
                            title: CustomerCatalogPresentation.productName(item.name, identifier: item.oem),
                            subtitle: nil,
                            priceLabel: item.usd.map { StorefrontFormat.money($0, currency: .USD) } ?? "POR",
                            stockLabel: item.stock.label,
                            ratingLabel: "—",
                            imageUrl: item.imageUrl,
                            liked: session.isLiked(oem: item.oem),
                            onLike: {
                                Task {
                                    try? await session.toggleWishlist(
                                        oem: item.oem,
                                        stockItemId: item.stockItemId
                                    )
                                }
                            },
                            onTap: { Task { await openProduct(item.stockItemId.uuidString) } }
                        )
                    }
                }
                .padding(8)
            }
        }
    }

    @ViewBuilder
    private func productRail(
        title: String,
        items: [CatalogListItem],
        action: @escaping () -> Void
    ) -> some View {
        ShopMerchTitleRow(title: title, actionLabel: "See all", onAction: action)
        if items.isEmpty {
            ShopHonestEmpty(
                title: "No parts yet",
                bodyText: "No stock rows yet. If filters also look empty, reload the catalog SoR."
            )
        } else {
            ShopHorizontalRail(items: items) { item in
                ShopProductCard(
                    title: CustomerCatalogPresentation.productName(item.name, identifier: item.oem),
                    subtitle: nil,
                    priceLabel: item.usd.map { StorefrontFormat.money($0, currency: .USD) } ?? "POR",
                    stockLabel: item.stock.label,
                    ratingLabel: "—",
                    imageUrl: item.imageUrl,
                    liked: session.isLiked(oem: item.oem),
                    onLike: {
                        Task {
                            try? await session.toggleWishlist(
                                oem: item.oem,
                                stockItemId: item.stockItemId
                            )
                        }
                    },
                    onTap: { Task { await openProduct(item.stockItemId.uuidString) } }
                )
            }
        }
    }

    private var newestItems: [CatalogListItem] {
        newestRail.isEmpty ? Array(browseItems.prefix(8)) : newestRail
    }

    private var popularItems: [CatalogListItem] {
        if !popularRail.isEmpty { return popularRail }
        let tail = Array(browseItems.dropFirst(8).prefix(8))
        return tail.isEmpty ? newestItems : tail
    }

    private var categoryPlpBody: some View {
        CategoryPlpScreen(
            title: (selectedFitment?.compactLabel).flatMap { $0.isEmpty ? nil : $0 } ?? activeCategory ?? "Browse",
            products: browseItems,
            categoryLabels: browseCategoryLabels,
            busy: busy,
            filterState: $filterState,
            sortOption: $sortOption,
            onBack: { route = .home },
            onOpenProduct: { oem in Task { await openProduct(oem) } }
        )
    }

    private var browseCategoryLabels: [String] {
        let fromItems = browseItems.compactMap { $0.category.flatMap(CatalogCategoryFilter.resolve)?.parent.label }
        let merged = Array(Set(categories + fromItems)).sorted()
        return merged.isEmpty ? categories : merged
    }

    // MARK: - PDP

    @ViewBuilder
    private func productBody(_ product: CatalogProduct) -> some View {
        let galleryUrls = product.imageUrls.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        let gallery = galleryKeys(for: product)
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ZStack(alignment: .top) {
                        RoundedRectangle(cornerRadius: 0)
                            .fill(galleryUrls.isEmpty ? GTRColors.mist : Color.white)
                            .frame(height: 320)
                            .overlay {
                                ShopProductGalleryHero(
                                    imageUrls: galleryUrls,
                                    heroLabel: CustomerCatalogPresentation.productName(product.name, identifier: product.oem),
                                    selectedIndex: selectedGalleryIndex
                                )
                            }

                        HStack {
                            Button {
                                route = routeBeforeProduct
                                self.product = nil
                            } label: {
                                Image(systemName: "chevron.left")
                                    .font(.body.bold())
                                    .foregroundStyle(GTRColors.steel)
                                    .padding(10)
                                    .background(GTRColors.chalk.opacity(0.9), in: Circle())
                            }
                            Spacer()
                            Button {
                                Task {
                                    try? await session.toggleWishlist(
                                        oem: product.oem,
                                        stockItemId: product.stockItemId
                                    )
                                }
                            } label: {
                                Image(systemName: session.isLiked(oem: product.oem) ? "heart.fill" : "heart")
                                    .font(.body.bold())
                                    .foregroundStyle(GTRColors.primary)
                                    .padding(10)
                                    .background(GTRColors.chalk.opacity(0.9), in: Circle())
                            }
                            .disabled(busy)
                        }
                        .padding(16)

                        VStack {
                            Spacer()
                            ShopImageGalleryStrip(
                                items: gallery,
                                imageUrls: galleryUrls,
                                selected: selectedGalleryKey.isEmpty ? (galleryUrls.isEmpty ? gallery.first ?? product.oem : "img-0") : selectedGalleryKey,
                                onSelect: { key in
                                    selectedGalleryKey = key
                                    if key.hasPrefix("img-"), let idx = Int(key.dropFirst(4)) {
                                        selectedGalleryIndex = idx
                                    }
                                }
                            )
                            .padding(.horizontal, 16)
                            .padding(.bottom, 12)
                        }
                    }

                    VStack(alignment: .leading, spacing: 16) {
                        HStack {
                            Text(product.brand ?? "Nissan")
                                .font(GTRType.body(.subheadline))
                                .foregroundStyle(GTRColors.silverDim)
                            Spacer()
                            if let reviewStats, reviewStats.reviewCount > 0 {
                                ShopRatingRow(
                                    ratingLabel: String(
                                        format: "%.1f · %d",
                                        NSDecimalNumber(decimal: reviewStats.avgRating).doubleValue,
                                        reviewStats.reviewCount
                                    )
                                )
                            } else {
                                ShopRatingRow(ratingLabel: "No reviews yet")
                            }
                            Button("Reviews") { route = .pdpReviews }
                                .font(GTRType.label(.caption))
                        }

                        Text(CustomerCatalogPresentation.productName(product.name, identifier: product.oem))
                            .font(GTRType.display(.title2))
                            .foregroundStyle(GTRColors.steel)

                        HStack {
                            Text(product.usd.map { StorefrontFormat.money($0, currency: .USD) } ?? "Price on request")
                                .font(GTRType.displaySemi(.title2))
                                .foregroundStyle(GTRColors.accent)
                            Spacer()
                            ShopStatusChip(
                                text: product.stock.label,
                                tone: product.stock == .inStock ? .success : (product.stock == .low ? .warning : .danger)
                            )
                        }

                        if product.coreCharge > 0 {
                            Text("Core charge \(StorefrontFormat.money(product.coreCharge, currency: .USD)) — refunded on return of old unit")
                                .font(GTRType.body(.caption))
                                .foregroundStyle(GTRColors.silverDim)
                        }

                        ShopMerchTitleRow(title: "Product details", actionLabel: nil)
                        ShopExpandableDescription(text: product.descriptionText)

                        ShopMerchTitleRow(
                            title: "Reviews",
                            actionLabel: "See all",
                            onAction: { route = .pdpReviews }
                        )
                        Button {
                            route = .pdpReviews
                        } label: {
                            Text(
                                reviewStats.map {
                                    $0.reviewCount == 0
                                        ? "No reviews yet"
                                        : String(format: "%.1f average · %d review(s). Tap to read or submit.", NSDecimalNumber(decimal: $0.avgRating).doubleValue, $0.reviewCount)
                                } ?? "No reviews yet"
                            )
                            .font(GTRType.body(.subheadline))
                            .foregroundStyle(GTRColors.silverDim)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .buttonStyle(.plain)

                        Text(CustomerCatalogPresentation.fitmentMessage(
                            lines: product.fitmentLines,
                            generation: selectedFitment?.generation ?? garagePrimary?.generation,
                            engine: selectedFitment?.engine ?? garagePrimary?.engine
                        ))
                        .font(GTRType.body(.subheadline))
                        .foregroundStyle(GTRColors.steel)

                        ShopMerchTitleRow(title: "Qty", actionLabel: nil)
                        TextField("Qty", text: $qty)
                            .keyboardType(.decimalPad)
                            .font(GTRType.body())
                            .padding(10)
                            .background(
                                RoundedRectangle(cornerRadius: GTRRadius.sharp)
                                    .stroke(GTRColors.mist, lineWidth: 1)
                                    .background(Color.white, in: RoundedRectangle(cornerRadius: GTRRadius.sharp))
                            )
                            .disabled(busy)

                        if let error {
                            Text(error)
                                .font(GTRType.body(.footnote))
                                .foregroundStyle(GTRColors.primary)
                        }
                        if let status {
                            Text(status)
                                .font(GTRType.body(.footnote))
                                .foregroundStyle(GTRColors.silverDim)
                        }
                    }
                    .padding(16)
                    .padding(.bottom, 88)
                }
            }
            ShopPdpBuyBar(
                priceLabel: product.usd.map { StorefrontFormat.money($0, currency: .USD) } ?? "POR",
                ctaTitle: "Add to cart",
                enabled: !busy,
                onCta: { Task { await addToCart() } }
            )
        }
        .background(GTRColors.chalk.ignoresSafeArea())
        .onAppear {
            selectedGalleryKey = product.imageUrls.isEmpty ? galleryKeys(for: product).first ?? product.oem : "img-0"
            selectedGalleryIndex = 0
        }
    }

    // MARK: - Actions

    private func galleryKeys(for product: CatalogProduct) -> [String] {
        return (0..<max(1, product.imageUrls.count)).map { "Photo \($0 + 1)" }
    }

    private func categorySymbol(_ name: String) -> String {
        let n = name.lowercased()
        if n.contains("brake") { return "circle.dashed" }
        if n.contains("filter") { return "line.3.horizontal.decrease" }
        if n.contains("engine") { return "wrench.and.screwdriver" }
        if n.contains("suspension") { return "gearshape" }
        if n.contains("electric") { return "bolt.fill" }
        if n.contains("cool") { return "thermometer" }
        if n.contains("body") { return "car.fill" }
        return "wrench.and.screwdriver"
    }

    private func refreshBrowse(category: String? = nil) async {
        busy = true
        defer { busy = false }
        do {
            let result = try await session.api.listCatalogBrowse(category: category, limit: 50)
            browseItems = result.items
            if category == nil {
                carouselSlides = (try? await session.api.listStorefrontHomeCarousel(limit: 6)) ?? []
                let rails = try? await session.api.listStorefrontHomeRails(limit: 12)
                popularRail = rails?.movers ?? []
                newestRail = rails?.newest ?? []
            }
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func loadVehicleCatalog() async {
        vehicleBusy = true
        defer { vehicleBusy = false }
        do {
            vehicleRows = try await session.api.listVehicleMaster()
            vehicleError = nil
        } catch {
            vehicleError = error.localizedDescription
        }
        if let garage = try? await session.api.listGarage() {
            garagePrimary = garage.first(where: \.isPrimary) ?? garage.first
        }
    }

    private func selectModelFromDirectory(_ modelName: String) async {
        let target = modelName
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "^Nissan\\s+", with: "", options: [.regularExpression, .caseInsensitive])
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if let match = vehicleRows.first(where: { row in
            row.modelVariant
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .replacingOccurrences(of: "^Nissan\\s+", with: "", options: [.regularExpression, .caseInsensitive])
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .caseInsensitiveCompare(target) == .orderedSame
        }) {
            await confirmCascade(
                maker: VehicleCascade.deriveMaker(match) ?? "Nissan",
                model: match.modelVariant.trimmingCharacters(in: .whitespacesAndNewlines),
                generation: match.chassisCode.trimmingCharacters(in: .whitespacesAndNewlines),
                engine: match.engineCode?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
            )
        } else {
            await applyCategoryFilter(modelName)
        }
    }

    private func confirmCascade(
        maker: String,
        model: String,
        generation: String,
        engine: String?
    ) async {
        guard let selected = VehicleCascade.fromCascade(
            maker: maker,
            model: model,
            generation: generation,
            engine: engine,
            rows: vehicleRows
        ) else {
            vehicleError = "Selection not found."
            return
        }
        await applySelectedVehicle(selected)
    }

    private func confirmVin(_ vin: String) async {
        guard let selected = VehicleCascade.resolveVin(vehicleRows, vinRaw: vin) else {
            vehicleError = "VIN not found."
            return
        }
        await applySelectedVehicle(selected)
    }

    private func applySelectedVehicle(_ selected: SelectedFitmentVehicle) async {
        selectedFitment = selected
        vehicleBusy = true
        busy = true
        defer {
            vehicleBusy = false
            busy = false
        }
        do {
            let result = try await session.api.listCatalogForVehicle(
                chassisCode: selected.generation,
                engineCode: selected.engine,
                limit: 50
            )
            browseItems = result.items
            activeCategory = selected.generation
            filterState.category = selected.generation
            route = .categoryPlp
            vehicleError = nil
            status = result.items.isEmpty
                ? "Vehicle set — no stocked parts for this chassis/engine yet."
                : "Scoped to \(selected.compactLabel)"
            error = nil
        } catch {
            vehicleError = error.localizedDescription
        }
    }

    private func applyCategoryFilter(_ category: String?) async {
        activeCategory = category?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        filterState.category = activeCategory
        route = .categoryPlp
        await refreshBrowse(category: activeCategory)
    }

    private func openProduct(_ oem: String) async {
        busy = true
        defer { busy = false }
        do {
            routeBeforeProduct = route == .product || route == .pdpReviews ? routeBeforeProduct : route
            product = try await session.api.loadCatalogProduct(oem: oem)
            reviewStats = try? await session.api.getProductReviewStats(
                stockItemId: product?.stockItemId,
                oem: nil
            )
            route = .product
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func addToCart() async {
        guard let product else { return }
        guard let q = Decimal(string: qty.trimmingCharacters(in: .whitespacesAndNewlines)), q > 0 else {
            error = "Qty must be > 0"
            return
        }
        busy = true
        defer { busy = false }
        do {
            let result = try await session.api.addCartLineByOem(oem: product.oem, qty: q)
            status = "Added · cart \(result.cartId.uuidString.prefix(8))… · line \(result.lineId.uuidString.prefix(8))…"
            error = nil
            onCartChanged?()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func scheduleSuggestions(for raw: String) {
        searchTask?.cancel()
        let q = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard q.count >= 2 else {
            suggestions = []
            showSuggestions = false
            return
        }
        showSuggestions = true
        searchTask = Task {
            try? await Task.sleep(nanoseconds: 300_000_000)
            guard !Task.isCancelled else { return }
            let result = await fetchSuggestions(query: q)
            guard !Task.isCancelled else { return }
            suggestions = result.suggestions
            facetChips = result.facetChips
            searchBackend = result.backend
        }
    }

    private func selectSuggestion(_ row: SearchSuggestion) async {
        showSuggestions = false
        suggestions = []
        query = row.title
        if let oem = row.oem {
            await openProduct(oem)
        } else {
            await applyCategoryFilter(row.filterQuery ?? row.title)
        }
    }

    private struct SuggestionFetchResult {
        let suggestions: [SearchSuggestion]
        let facetChips: [(String, String)]
        let backend: String?
    }

    private func fetchSuggestions(query: String) async -> SuggestionFetchResult {
        let products = (try? await session.api.searchProducts(query: query, limit: 20)) ?? []
        return SuggestionFetchResult(
            suggestions: products.map {
                SearchSuggestion(kind: .part,
                    title: CustomerCatalogPresentation.productName($0.name, identifier: $0.oem),
                    oem: $0.stockItemId.uuidString)
            },
            facetChips: [], backend: nil
        )
    }

}

// MARK: - Suggestion models

private enum SuggestKind: String, CaseIterable {
    case category, model, part
    var label: String {
        switch self {
        case .category: return "Category / type"
        case .model: return "Model"
        case .part: return "Products"
        }
    }
    var systemImage: String {
        switch self {
        case .category: return "square.grid.2x2"
        case .model: return "car"
        case .part: return "shippingbox"
        }
    }
}

private struct SearchSuggestion: Identifiable {
    let kind: SuggestKind
    let title: String
    var subtitle: String? = nil
    var oem: String? = nil
    var filterQuery: String? = nil
    var id: String { "\(kind.rawValue)-\(title)-\(oem ?? "")" }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}

private extension Character {
    var isLetterOrNumber: Bool { isLetter || isNumber }
}

#Preview {
    NavigationStack {
        CatalogScreen(initialOem: .constant(nil))
    }
    .environmentObject(StorefrontSession(api: FakeStorefrontApi()))
}
