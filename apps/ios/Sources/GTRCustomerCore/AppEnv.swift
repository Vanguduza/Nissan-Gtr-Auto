import Foundation
import CoreFoundation

/// Env placeholders — scheme env, then Info.plist (xcconfig). Never hardcode secrets.
public enum AppEnv {
    public static var supabaseURL: String {
        env("SUPABASE_URL")
    }

    public static var supabaseAnonKey: String {
        env("SUPABASE_ANON_KEY")
    }

    /// Debug-only bootstrap customer JWT for AuthZ RPCs (scheme env only — not Info.plist).
    /// Prefer Sign-in UI; when unset, Bearer starts as anon until GoTrue / AuthTokenStore supplies a session.
    public static var accessToken: String? {
        #if DEBUG
        let raw = ProcessInfo.processInfo.environment["SUPABASE_ACCESS_TOKEN"] ?? ""
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
        #else
        return nil
        #endif
    }

    /// Force Fake even when URL + anon are set (`STOREFRONT_FORCE_FAKE=1|true|yes`).
    public static var forceFake: Bool {
        let raw = env("STOREFRONT_FORCE_FAKE").lowercased()
        return ["1", "true", "yes", "on"].contains(raw)
    }

    public static var isConfigured: Bool {
        !supabaseURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !supabaseAnonKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// Live when configured and not force-faked.
    public static var prefersLive: Bool {
        isConfigured && !forceFake
    }

    public static let productionSupabaseHost = "api.nissangtrauto.co.zw"
    public static let productionProjectRef = "53d39b5d-bf19-4cf1-9a5b-0904192d90d1"

    /// Exact self-hosted project scope. Actual JWT signatures are validated by
    /// the backend; the build also verifies the separately reviewed public key fingerprint.
    public static func validateReleaseConfiguration(url: String, anonKey: String, forceFake: Bool) throws {
        let origin = "https://" + productionSupabaseHost
        guard !forceFake, url == origin || url == origin + "/" else {
            throw StorefrontError.notConfigured
        }
        let key = anonKey.trimmingCharacters(in: .whitespacesAndNewlines)
        let parts = key.split(separator: ".", omittingEmptySubsequences: false)
        guard key.utf8.count <= 16384, parts.count == 3,
              parts.allSatisfy({ $0.range(of: #"^[A-Za-z0-9_-]+$"#, options: .regularExpression) != nil }),
              parts[2].count == 43, parts[2] != String(repeating: "A", count: 43)
        else { throw StorefrontError.notConfigured }

        func decode(_ part: Substring) -> [String: Any]? {
            var base64 = String(part).replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
            base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
            guard let bytes = Data(base64Encoded: base64) else { return nil }
            return (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any]
        }
        guard let header = decode(parts[0]), let claims = decode(parts[1]),
              header["alg"] as? String == "HS256", header["typ"] as? String == "JWT",
              claims["role"] as? String == "anon",
              claims["iss"] as? String == origin + "/auth/v1",
              claims["project_ref"] as? String == productionProjectRef,
              claims["aud"] as? String == "authenticated",
              let expiry = claims["exp"] as? NSNumber,
              CFGetTypeID(expiry) != CFBooleanGetTypeID(),
              expiry.doubleValue.isFinite, expiry.doubleValue > Date().timeIntervalSince1970
        else { throw StorefrontError.notConfigured }
    }

    /// Digits-only E.164 for `wa.me` CTA. Empty means the optional CTA is unavailable.
    public static var whatsappE164Digits: String {
        env("WHATSAPP_E164").filter(\.isNumber)
    }

    /// Scheme `ProcessInfo` first, then generated Info.plist keys from `Config/Shared.xcconfig`.
    private static func env(_ key: String) -> String {
        if let fromProcess = ProcessInfo.processInfo.environment[key]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
            !fromProcess.isEmpty {
            return fromProcess
        }
        if let fromPlist = Bundle.main.object(forInfoDictionaryKey: key) as? String {
            let trimmed = fromPlist.trimmingCharacters(in: .whitespacesAndNewlines)
            // Unexpanded $(VAR) placeholders count as unset.
            if !trimmed.isEmpty, !trimmed.hasPrefix("$(") {
                return trimmed
            }
        }
        return ""
    }
}
