import SwiftUI

/// Horizontal featured carousel loaded from `list_storefront_home_carousel`.
struct StorefrontCarouselRailView: View {
    let slides: [StorefrontCarouselSlide]
    var onOpenSlide: (StorefrontCarouselSlide) -> Void

    var body: some View {
        if slides.isEmpty {
            EmptyView()
        } else {
            VStack(alignment: .leading, spacing: 10) {
                ShopMerchTitleRow(title: "Featured", actionLabel: nil)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 12) {
                        ForEach(slides) { slide in
                            Button {
                                onOpenSlide(slide)
                            } label: {
                                HStack(spacing: 12) {
                                    Group {
                                        if let img = slide.imageUrl, !img.isEmpty {
                                            ShopRemoteImage(url: img, placeholderLabel: "—", contentMode: .fit)
                                                .padding(4)
                                                .background(Color.white, in: RoundedRectangle(cornerRadius: GTRRadius.control))
                                        } else {
                                            RoundedRectangle(cornerRadius: GTRRadius.control)
                                                .fill(GTRColors.mist)
                                                .overlay {
                                                    Image(systemName: "shippingbox")
                                                        .foregroundStyle(GTRColors.steel)
                                                }
                                        }
                                    }
                                    .frame(width: 88, height: 80)

                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(slide.name)
                                            .font(GTRType.displaySemi(.subheadline))
                                            .foregroundStyle(GTRColors.steel)
                                            .lineLimit(2)
                                            .multilineTextAlignment(.leading)
                                        if let caption = slide.caption, !caption.isEmpty {
                                            Text(caption)
                                                .font(GTRType.body(.caption))
                                                .foregroundStyle(GTRColors.silverDim)
                                                .lineLimit(1)
                                        }
                                        if let usd = slide.usd {
                                            Text(StorefrontFormat.money(usd, currency: .USD))
                                                .font(GTRType.labelBold(.subheadline))
                                                .foregroundStyle(GTRColors.steel)
                                        }
                                    }
                                    Spacer(minLength: 0)
                                }
                                .padding(10)
                                .frame(width: 268, alignment: .leading)
                                .background(Color.white, in: RoundedRectangle(cornerRadius: GTRRadius.control))
                                .overlay(
                                    RoundedRectangle(cornerRadius: GTRRadius.control)
                                        .stroke(GTRColors.mist, lineWidth: 1)
                                )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 2)
                }
            }
        }
    }
}

/// Home horizontal rail showcasing enlarged Nissan model hero cards (excluding GT-R).
struct ShopByModelRailView: View {
    let models: [ShopModelEntry]
    var onSelectModel: (String) -> Void
    var onSeeAllModels: () -> Void

    var body: some View {
        if models.isEmpty {
            EmptyView()
        } else {
            VStack(alignment: .leading, spacing: 10) {
                ShopMerchTitleRow(
                    title: "Shop by Nissan model",
                    actionLabel: "All models",
                    onAction: onSeeAllModels
                )
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(alignment: .top, spacing: 12) {
                        ForEach(models) { model in
                            ModelHeroCardView(model: model) {
                                onSelectModel(model.rawModelName)
                            }
                        }
                    }
                    .padding(.horizontal, 2)
                }
            }
        }
    }
}

struct ModelHeroCardView: View {
    let model: ShopModelEntry
    var onTap: () -> Void

    private var artworkURL: URL? {
        guard let raw = VehicleArtworkCatalog.modelArtworkPublicUrl(
            model: model.displayName,
            generation: model.sampleChassis,
            supabaseURL: AppEnv.supabaseURL
        ) else {
            return nil
        }
        return URL(string: raw)
    }

    var body: some View {
        Button(action: onTap) {
            VStack(spacing: 8) {
                ZStack {
                    RoundedRectangle(cornerRadius: GTRRadius.control)
                        .fill(GTRColors.mist.opacity(0.6))
                    if let artworkURL {
                        AsyncImage(url: artworkURL) { phase in
                            switch phase {
                            case .success(let image):
                                image
                                    .resizable()
                                    .scaledToFill()
                            default:
                                Image(systemName: "car.fill")
                                    .font(.system(size: 28))
                                    .foregroundStyle(GTRColors.silverDim)
                            }
                        }
                        .clipShape(RoundedRectangle(cornerRadius: GTRRadius.control))
                    } else {
                        Image(systemName: "car.fill")
                            .font(.system(size: 28))
                            .foregroundStyle(GTRColors.silverDim)
                    }
                }
                .frame(width: 132, height: 80)

                Text(model.displayName)
                    .font(GTRType.displaySemi(.subheadline))
                    .foregroundStyle(GTRColors.steel)
                    .lineLimit(1)

                if let year = model.yearLabel {
                    Text(year)
                        .font(GTRType.body(.caption2))
                        .foregroundStyle(GTRColors.silverDim)
                        .lineLimit(1)
                }
            }
            .padding(10)
            .frame(maxWidth: .infinity)
            .background(Color.white, in: RoundedRectangle(cornerRadius: GTRRadius.control))
            .overlay(
                RoundedRectangle(cornerRadius: GTRRadius.control)
                    .stroke(GTRColors.mist, lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
    }
}

/// MegaZip-style All Nissan Models directory (includes every model in the catalog, including GT-R).
struct AllModelsScreen: View {
    let vehicleRows: [VehicleMasterRow]
    var onBack: () -> Void
    var onSelectModel: (String) -> Void

    private enum ModelYearEra: String, CaseIterable, Identifiable {
        case all = "All years"
        case y2020s = "2020s"
        case y2010s = "2010s"
        case y2000s = "2000s"
        case y1990s = "1990s"
        case classic = "Classic"

        var id: String { rawValue }

        var range: ClosedRange<Int>? {
            switch self {
            case .all: return nil
            case .y2020s: return 2020...2029
            case .y2010s: return 2010...2019
            case .y2000s: return 2000...2009
            case .y1990s: return 1990...1999
            case .classic: return 1950...1989
            }
        }
    }

    @State private var search = ""
    @State private var selectedEra: ModelYearEra = .all

    private var allModels: [ShopModelEntry] {
        VehicleArtworkCatalog.buildShopByModels(vehicleRows, excludeGtr: false)
    }

    private var filteredModels: [ShopModelEntry] {
        let needle = search.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return allModels.filter { model in
            let matchesQuery = needle.isEmpty
                || model.displayName.lowercased().contains(needle)
                || model.searchTokens.contains { $0.lowercased().contains(needle) }
            guard matchesQuery else { return false }
            guard let range = selectedEra.range else { return true }
            guard let start = model.yearStart ?? model.yearEnd,
                  let end = model.yearEnd ?? model.yearStart
            else { return false }
            return start <= range.upperBound && end >= range.lowerBound
        }
    }

    private var groupedBuckets: [(letter: String, models: [ShopModelEntry])] {
        let dict = Dictionary(grouping: filteredModels) { model -> String in
            let first = model.displayName.first.map { String($0).uppercased() } ?? "#"
            if let ch = first.first, ch.isLetter || ch.isNumber { return first }
            return "#"
        }
        return dict.keys.sorted().map { ($0, dict[$0] ?? []) }
    }

    var body: some View {
        ShopDefaultScreen(
            title: "All Nissan models",
            subtitle: "\(allModels.count) models",
            onBack: onBack,
            scrollable: true
        ) {
            ShopSearchBar(placeholder: "Search model, chassis or engine", text: $search)

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(ModelYearEra.allCases) { era in
                        let active = selectedEra == era
                        Button(era.rawValue) {
                            selectedEra = era
                        }
                        .font(GTRType.label(.caption))
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(
                            active ? GTRColors.primary.opacity(0.14) : Color.white,
                            in: Capsule()
                        )
                        .overlay(
                            Capsule().stroke(active ? GTRColors.primary : GTRColors.mist, lineWidth: 1)
                        )
                        .foregroundStyle(active ? GTRColors.primary : GTRColors.steel)
                    }
                }
            }

            if filteredModels.isEmpty {
                ShopHonestEmpty(
                    title: "No matching models",
                    bodyText: "Try a different model name, chassis code or year range."
                )
            } else {
                ForEach(groupedBuckets, id: \.letter) { bucket in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(bucket.letter)
                            .font(GTRType.displaySemi(.headline))
                            .foregroundStyle(GTRColors.silverDim)
                        LazyVGrid(
                            columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)],
                            spacing: 10
                        ) {
                            ForEach(bucket.models) { model in
                                ModelHeroCardView(model: model) {
                                    onSelectModel(model.rawModelName)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
