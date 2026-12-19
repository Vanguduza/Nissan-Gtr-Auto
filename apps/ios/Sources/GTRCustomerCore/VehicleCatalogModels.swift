import Foundation

/// Live `vehicle_master` row — cascade source for maker → model → generation → engine.
public struct VehicleMasterRow: Identifiable, Sendable, Equatable {
    public var id: String?
    public var vinPrefix: String?
    public var chassisCode: String
    public var engineCode: String?
    public var productionYear: Int?
    public var modelVariant: String

    public var stableId: String {
        id ?? "\(modelVariant)|\(chassisCode)|\(engineCode ?? "")|\(vinPrefix ?? "")"
    }

    public init(
        id: String? = nil,
        vinPrefix: String? = nil,
        chassisCode: String,
        engineCode: String? = nil,
        productionYear: Int? = nil,
        modelVariant: String
    ) {
        self.id = id
        self.vinPrefix = vinPrefix
        self.chassisCode = chassisCode
        self.engineCode = engineCode
        self.productionYear = productionYear
        self.modelVariant = modelVariant
    }
}

/// Session fitment after Select vehicle confirm.
public struct SelectedFitmentVehicle: Sendable, Equatable {
    public var make: String?
    public var model: String
    public var generation: String
    public var engine: String?
    public var vin: String?
    public var vinPrefix: String?

    public init(
        make: String?,
        model: String,
        generation: String,
        engine: String?,
        vin: String? = nil,
        vinPrefix: String? = nil
    ) {
        self.make = make
        self.model = model
        self.generation = generation
        self.engine = engine
        self.vin = vin
        self.vinPrefix = vinPrefix
    }

    /// Compact bar — model · chassis · engine (no maker / Nissan tag).
    public var compactLabel: String {
        let parts = [model, generation, engine ?? ""].map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if !parts.isEmpty { return parts.joined(separator: " · ") }
        if let vin, !vin.isEmpty { return "VIN \(vin)" }
        return ""
    }
}

public enum VehicleCascade {
    public static func deriveMaker(_ row: VehicleMasterRow) -> String? {
        let variant = row.modelVariant.trimmingCharacters(in: .whitespaces)
        if variant.uppercased().hasPrefix("DATSUN") { return "Datsun" }
        if variant.lowercased().hasPrefix("nissan") { return "Nissan" }
        if variant.lowercased().hasPrefix("infiniti") { return "Infiniti" }
        let vp = (row.vinPrefix ?? "").trimmingCharacters(in: .whitespaces).uppercased()
        if vp.hasPrefix("JNK") { return "Infiniti" }
        if vp.hasPrefix("JN") { return "Nissan" }
        return nil
    }

    public static func makers(_ rows: [VehicleMasterRow]) -> [String] {
        Array(Set(rows.compactMap { deriveMaker($0) })).sorted()
    }

    public static func models(_ rows: [VehicleMasterRow], maker: String) -> [String] {
        Array(Set(rows.filter { deriveMaker($0) == maker }.map {
            $0.modelVariant.trimmingCharacters(in: .whitespaces)
        }.filter { !$0.isEmpty })).sorted()
    }

    public static func generations(_ rows: [VehicleMasterRow], maker: String, model: String) -> [String] {
        Array(Set(rows.filter {
            deriveMaker($0) == maker && $0.modelVariant.trimmingCharacters(in: .whitespaces) == model
        }.map { $0.chassisCode.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty })).sorted()
    }

    public static func engines(
        _ rows: [VehicleMasterRow],
        maker: String,
        model: String,
        generation: String
    ) -> [String] {
        Array(Set(rows.filter {
            deriveMaker($0) == maker
                && $0.modelVariant.trimmingCharacters(in: .whitespaces) == model
                && $0.chassisCode.trimmingCharacters(in: .whitespaces) == generation
        }.compactMap {
            $0.engineCode?.trimmingCharacters(in: .whitespaces)
        }.filter { !$0.isEmpty })).sorted()
    }

    public static func resolveVin(_ rows: [VehicleMasterRow], vinRaw: String) -> SelectedFitmentVehicle? {
        let vin = vinRaw.trimmingCharacters(in: .whitespaces).uppercased()
        guard vin.count >= 11 else { return nil }
        let needle = String(vin.prefix(11))
        guard let match = rows.first(where: { row in
            let vp = (row.vinPrefix ?? "").trimmingCharacters(in: .whitespaces).uppercased()
            guard !vp.isEmpty else { return false }
            return needle.hasPrefix(vp) || vp.hasPrefix(String(needle.prefix(vp.count)))
        }) else { return nil }
        return SelectedFitmentVehicle(
            make: deriveMaker(match),
            model: match.modelVariant.trimmingCharacters(in: .whitespaces),
            generation: match.chassisCode.trimmingCharacters(in: .whitespaces),
            engine: match.engineCode?.trimmingCharacters(in: .whitespaces).nilIfEmpty,
            vin: vin,
            vinPrefix: match.vinPrefix
        )
    }

    public static func fromCascade(
        maker: String,
        model: String,
        generation: String,
        engine: String?,
        rows: [VehicleMasterRow]
    ) -> SelectedFitmentVehicle? {
        guard let row = rows.first(where: {
            deriveMaker($0) == maker
                && $0.modelVariant.trimmingCharacters(in: .whitespaces) == model
                && $0.chassisCode.trimmingCharacters(in: .whitespaces) == generation
                && (engine == nil || engine!.isEmpty || $0.engineCode?.trimmingCharacters(in: .whitespaces) == engine)
        }) else { return nil }
        return SelectedFitmentVehicle(
            make: maker,
            model: model,
            generation: generation,
            engine: (engine?.nilIfEmpty) ?? row.engineCode?.trimmingCharacters(in: .whitespaces).nilIfEmpty,
            vinPrefix: row.vinPrefix
        )
    }
}

public struct ShopModelEntry: Identifiable, Sendable, Equatable {
    public var id: String { displayName }
    public let displayName: String
    public let rawModelName: String
    public let sampleChassis: String
    public let yearStart: Int?
    public let yearEnd: Int?
    public let variantCount: Int
    public let searchTokens: [String]

    public var yearLabel: String? {
        if let start = yearStart, let end = yearEnd, start != end {
            return "\(start)–\(end)"
        }
        if let start = yearStart { return "\(start)" }
        if let end = yearEnd { return "\(end)" }
        return nil
    }

    public init(
        displayName: String,
        rawModelName: String,
        sampleChassis: String,
        yearStart: Int?,
        yearEnd: Int?,
        variantCount: Int,
        searchTokens: [String]
    ) {
        self.displayName = displayName
        self.rawModelName = rawModelName
        self.sampleChassis = sampleChassis
        self.yearStart = yearStart
        self.yearEnd = yearEnd
        self.variantCount = variantCount
        self.searchTokens = searchTokens
    }
}

public enum ProductImageURLResolver {
    public static func resolve(_ raw: String?, supabaseURL: String) -> String? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        let lower = trimmed.lowercased()
        if lower.hasPrefix("https://") || lower.hasPrefix("http://") {
            return trimmed
        }
        let baseRaw = supabaseURL.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let origin = baseRaw.isEmpty ? "https://\(AppEnv.productionSupabaseHost)" : baseRaw
        let path = trimmed.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return "\(origin)/storage/v1/object/public/product-images/\(path)"
    }
}

public enum VehicleArtworkCatalog {
    public static func isGtrFamily(_ name: String) -> Bool {
        let norm = name
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .replacingOccurrences(of: "[^a-z0-9]+", with: "", options: .regularExpression)
        return norm == "gtr"
            || norm == "nissangtr"
            || norm.hasPrefix("gtrr3")
            || norm.hasPrefix("nissangtrr3")
    }

    public static func buildShopByModels(_ rows: [VehicleMasterRow], excludeGtr: Bool) -> [ShopModelEntry] {
        guard !rows.isEmpty else { return [] }
        let grouped = Dictionary(grouping: rows) { row in
            row.modelVariant
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .replacingOccurrences(of: "^Nissan\\s+", with: "", options: [.regularExpression, .caseInsensitive])
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return grouped.compactMap { clean, group -> ShopModelEntry? in
            guard !clean.isEmpty else { return nil }
            if excludeGtr && isGtrFamily(clean) { return nil }
            let years = group.compactMap(\.productionYear)
            let chassis = Array(Set(group.map { $0.chassisCode.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty })).sorted()
            let engines = Array(Set(group.compactMap { $0.engineCode?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty })).sorted()
            return ShopModelEntry(
                displayName: clean,
                rawModelName: group[0].modelVariant.trimmingCharacters(in: .whitespacesAndNewlines),
                sampleChassis: chassis.first ?? "",
                yearStart: years.min(),
                yearEnd: years.max(),
                variantCount: group.count,
                searchTokens: Array(Set(chassis + engines)).sorted()
            )
        }
        .sorted { $0.displayName.uppercased() < $1.displayName.uppercased() }
    }

    private static let artworkByModel: [String: String] = [
        "180sx": "nissan_180sx.webp",
        "200sx": "nissan_200sx_silvia.webp",
        "240sx": "nissan_200sx_silvia.webp",
        "280zx": "nissan_fairlady_z_z33.webp",
        "300zx": "nissan_fairlady_z_z33.webp",
        "310310gx": "nissan_sunny_hatch.webp",
        "350z": "nissan_350z.webp",
        "370z": "nissan_370z.webp",
        "ad": "nissan_ad_wagon.webp",
        "adwagon": "nissan_ad_wagon.webp",
        "almera": "nissan_almera.webp",
        "altima": "nissan_altima.webp",
        "armada": "nissan_patrol_y61.webp",
        "atlas": "nissan_atlas.webp",
        "atlascondor": "nissan_atlas.webp",
        "austerstanza": "nissan_stanza.webp",
        "avenir": "nissan_avenir_wagon.webp",
        "axxess": "nissan_prairie_hatch.webp",
        "bassara": "nissan_elgrand_e50.webp",
        "be": "nissan_march_micra.webp",
        "bluebird": "nissan_bluebird.webp",
        "bluebirdsylphy": "nissan_sylphy.webp",
        "cabstar": "nissan_cabstar.webp",
        "caravan": "nissan_nv350_caravan.webp",
        "caravanhomy": "nissan_nv350_caravan.webp",
        "cedric": "nissan_cedric.webp",
        "cedricgloria": "nissan_cedric.webp",
        "cefiro": "nissan_cefiro.webp",
        "cima": "nissan_cima.webp",
        "civilian": "nissan_civilian.webp",
        "clipper": "nissan_clipper.webp",
        "crew": "nissan_cedric.webp",
        "cube": "nissan_note.webp",
        "cubecubecubic": "nissan_note.webp",
        "datsun": "nissan_navara_d22.webp",
        "datsun810": "nissan_bluebird.webp",
        "dayz": "nissan_dayz.webp",
        "dualis": "nissan_x_trail_t31.webp",
        "elgrand": "nissan_elgrand_e52.webp",
        "exa": "nissan_pulsar_hatch.webp",
        "expert": "nissan_expert.webp",
        "fairladyz": "nissan_fairlady_z_z34.webp",
        "figaro": "nissan_march_micra.webp",
        "frontier": "nissan_frontier.webp",
        "fuga": "nissan_fuga.webp",
        "gloria": "nissan_gloria.webp",
        "gtr": "nissan_gt_r_r35.webp",
        "hypermini": "nissan_leaf.webp",
        "infinitiq45": "nissan_cima.webp",
        "juke": "nissan_juke.webp",
        "kicks": "nissan_kicks.webp",
        "lafesta": "nissan_lafesta.webp",
        "largo": "nissan_serena_c24.webp",
        "laurel": "nissan_laurel.webp",
        "laurelspirit": "nissan_laurel.webp",
        "leaf": "nissan_leaf.webp",
        "leopard": "nissan_cefiro.webp",
        "march": "nissan_march_micra.webp",
        "maxima": "nissan_maxima.webp",
        "micra": "nissan_march_micra.webp",
        "micracc": "nissan_march_micra.webp",
        "mistral": "nissan_terrano.webp",
        "moco": "nissan_roox.webp",
        "murano": "nissan_murano_z51.webp",
        "navara": "nissan_navara_d23.webp",
        "note": "nissan_note.webp",
        "np200": "nissan_np300.webp",
        "np300": "nissan_np300.webp",
        "nv200": "nissan_nv200.webp",
        "nv350": "nissan_nv350_caravan.webp",
        "otti": "nissan_dayz.webp",
        "pao": "nissan_march_micra.webp",
        "passatvolkswagen": "nissan_bluebird.webp",
        "pathfinder": "nissan_pathfinder_r51.webp",
        "patrol": "nissan_patrol_y61.webp",
        "pickup": "nissan_navara_d22.webp",
        "pino": "nissan_dayz.webp",
        "prairie": "nissan_prairie_hatch.webp",
        "prairieliberty": "nissan_prairie_hatch.webp",
        "presage": "nissan_elgrand_e51.webp",
        "presea": "nissan_presea.webp",
        "president": "nissan_cima.webp",
        "primera": "nissan_primera.webp",
        "pulsar": "nissan_pulsar.webp",
        "pulsarlangleylibertavilla": "nissan_pulsar_hatch.webp",
        "qashqai": "nissan_x_trail_t32.webp",
        "quest": "nissan_quest.webp",
        "rasheen": "nissan_x_trail_t30.webp",
        "rnessa": "nissan_avenir_wagon.webp",
        "rogue": "nissan_x_trail_t32.webp",
        "roox": "nissan_roox.webp",
        "safari": "nissan_patrol_y61.webp",
        "santanavolkswagen": "nissan_laurel.webp",
        "scargo": "nissan_nv200.webp",
        "sentra": "nissan_sentra.webp",
        "sentra200sx": "nissan_sentra.webp",
        "serena": "nissan_serena_c26.webp",
        "silvia": "nissan_silvia_s15.webp",
        "silviagazelle": "nissan_silvia_s13.webp",
        "skyline": "nissan_skyline_v37.webp",
        "stagea": "nissan_stagea.webp",
        "stanza": "nissan_stanza.webp",
        "sunny": "nissan_sunny.webp",
        "sunnyluchino": "nissan_sunny.webp",
        "sunnytruck": "nissan_navara_d22.webp",
        "sylphy": "nissan_sylphy.webp",
        "teana": "nissan_teana.webp",
        "terrano": "nissan_terrano.webp",
        "terranoregulus": "nissan_terrano.webp",
        "tiida": "nissan_tiida_hatch.webp",
        "tiidatiidalatio": "nissan_tiida_sedan.webp",
        "tino": "nissan_note.webp",
        "titan": "nissan_titan.webp",
        "truckhardbody": "nissan_navara_d22.webp",
        "van": "nissan_vanette.webp",
        "vanette": "nissan_vanette.webp",
        "versa": "nissan_versa.webp",
        "vertex": "nissan_vertex.webp",
        "wingroad": "nissan_wingroad.webp",
        "wingroadadexpert": "nissan_wingroad.webp",
        "xtrail": "nissan_x_trail_t32.webp",
        "xterra": "nissan_pathfinder_r51.webp",
    ]

    private static let genOverrides: [(pattern: String, file: String)] = [
        ("^d22", "nissan_navara_d22.webp"),
        ("^d40", "nissan_navara_d40.webp"),
        ("^d23", "nissan_navara_d23.webp"),
        ("^(bn)?r32", "nissan_gt_r_r32.webp"),
        ("^(bcn)?r33", "nissan_gt_r_r33.webp"),
        ("^(bn)?r34", "nissan_gt_r_r34.webp"),
        ("^r35", "nissan_gt_r_r35.webp"),
        ("^t30", "nissan_x_trail_t30.webp"),
        ("^t31", "nissan_x_trail_t31.webp"),
        ("^t32", "nissan_x_trail_t32.webp"),
        ("^t33", "nissan_x_trail_t33.webp"),
        ("^e50", "nissan_elgrand_e50.webp"),
        ("^e51", "nissan_elgrand_e51.webp"),
        ("^e52", "nissan_elgrand_e52.webp"),
        ("^c24", "nissan_serena_c24.webp"),
        ("^c25", "nissan_serena_c25.webp"),
        ("^c26", "nissan_serena_c26.webp"),
        ("^c27", "nissan_serena_c27.webp"),
        ("^(p|r)?s13", "nissan_silvia_s13.webp"),
        ("^(c)?s14", "nissan_silvia_s14.webp"),
        ("^s15", "nissan_silvia_s15.webp"),
        ("^(h)?z33", "nissan_fairlady_z_z33.webp"),
        ("^(h)?z34", "nissan_fairlady_z_z34.webp"),
        ("^z50", "nissan_murano_z50.webp"),
        ("^z51", "nissan_murano_z51.webp"),
        ("^z52", "nissan_murano_z52.webp"),
        ("^r51", "nissan_pathfinder_r51.webp"),
        ("^r52", "nissan_pathfinder_r52.webp"),
        ("^y60", "nissan_patrol_y60.webp"),
        ("^y61", "nissan_patrol_y61.webp"),
        ("^v35", "nissan_skyline_v35.webp"),
        ("^v36", "nissan_skyline_v36.webp"),
        ("^v37", "nissan_skyline_v37.webp"),
    ]

    public static func modelArtworkFilename(model: String, generation: String? = nil) -> String? {
        let gen = (generation ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .replacingOccurrences(of: "[^a-z0-9]", with: "", options: .regularExpression)
        if !gen.isEmpty {
            for rule in genOverrides {
                if gen.range(of: rule.pattern, options: [.regularExpression, .caseInsensitive]) != nil {
                    return rule.file
                }
            }
        }
        let trimmed = model.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let stripped = trimmed.replacingOccurrences(of: "^nissan\\s+", with: "", options: .regularExpression)
        let key = stripped.replacingOccurrences(of: "[^a-z0-9]", with: "", options: .regularExpression)
        if let hit = artworkByModel[key] { return hit }
        let fullKey = trimmed.replacingOccurrences(of: "[^a-z0-9]", with: "", options: .regularExpression)
        if let hit = artworkByModel[fullKey] { return hit }
        let firstPart = (stripped.split(separator: "/").first.map(String.init) ?? stripped)
            .replacingOccurrences(of: "[^a-z0-9]", with: "", options: .regularExpression)
        return artworkByModel[firstPart]
    }

    public static func modelArtworkPublicUrl(
        model: String,
        generation: String? = nil,
        supabaseURL: String = AppEnv.supabaseURL
    ) -> String? {
        guard let filename = modelArtworkFilename(model: model, generation: generation) else {
            return nil
        }
        let baseRaw = supabaseURL.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let origin = baseRaw.isEmpty ? "https://\(AppEnv.productionSupabaseHost)" : baseRaw
        return "\(origin)/storage/v1/object/public/vehicle-artwork/\(filename)"
    }
}

private extension String {
    var nilIfEmpty: String? {
        let t = trimmingCharacters(in: .whitespaces)
        return t.isEmpty ? nil : t
    }
}
