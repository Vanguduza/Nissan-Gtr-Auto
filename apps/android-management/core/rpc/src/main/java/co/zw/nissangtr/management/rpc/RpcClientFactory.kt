package co.zw.nissangtr.management.rpc

import java.net.URI
import java.util.Base64
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** Live transport in production; fake data is allowed only by an explicit debug caller. */
object RpcClientFactory {
    fun create(
        supabaseUrl: String,
        supabaseAnonKey: String,
        forceFake: Boolean = false,
        allowFake: Boolean = false,
    ): RpcClient {
        if (!isLive(supabaseUrl, supabaseAnonKey, forceFake, allowFake)) return FakeRpcClient()
        return SupabaseRpcClient.create(supabaseUrl.trim(), supabaseAnonKey.trim())
    }

    fun isLive(
        supabaseUrl: String,
        supabaseAnonKey: String,
        forceFake: Boolean = false,
        allowFake: Boolean = false,
    ): Boolean {
        // The library build type is authoritative; a caller cannot enable demo data in Release.
        val debugFakeAllowed = allowFake && BuildConfig.DEBUG
        if (!debugFakeAllowed) {
            require(!forceFake) { "Fake RPC transport is unavailable in production." }
            val url = runCatching { URI(supabaseUrl.trim()) }.getOrNull()
            require(url?.scheme == "https" && url.rawAuthority == "api.nissangtrauto.co.zw" &&
                (url.rawPath.isEmpty() || url.rawPath == "/") && url.rawQuery == null && url.rawFragment == null &&
                (supabaseUrl.trim() == "https://api.nissangtrauto.co.zw" || supabaseUrl.trim() == "https://api.nissangtrauto.co.zw/")) {
                "Production requires the canonical HTTPS Supabase project."
            }
            val key = supabaseAnonKey.trim()
            require(isPublicKey(key)) {
                "The self-hosted project's unexpired public anon JWT is required."
            }
        }
        return !forceFake && supabaseUrl.isNotBlank() && supabaseAnonKey.isNotBlank()
    }
    private fun isPublicKey(key: String): Boolean {
        return runCatching {
            val parts = key.split('.')
            if (key.length > 16384 || parts.size != 3 || parts.any { !Regex("[A-Za-z0-9_-]+").matches(it) } ||
                parts[2].length != 43 || parts[2] == "A".repeat(43)) return false
            val header = Json.parseToJsonElement(String(Base64.getUrlDecoder().decode(parts[0]))).jsonObject
            if (header["alg"]?.jsonPrimitive?.content != "HS256" || header["typ"]?.jsonPrimitive?.content != "JWT") return false
            val claims = Json.parseToJsonElement(String(Base64.getUrlDecoder().decode(parts[1]))).jsonObject
            val expiry = claims["exp"]?.jsonPrimitive
            val expiryValue = expiry?.takeUnless { it.isString }?.content?.toDoubleOrNull()
            val expiryValid = expiryValue != null && expiryValue.isFinite() && expiryValue > System.currentTimeMillis() / 1000.0
            claims["role"]?.jsonPrimitive?.content == "anon" &&
                claims["iss"]?.jsonPrimitive?.content == "https://api.nissangtrauto.co.zw/auth/v1" &&
                claims["project_ref"]?.jsonPrimitive?.content == "53d39b5d-bf19-4cf1-9a5b-0904192d90d1" &&
                claims["aud"]?.jsonPrimitive?.content == "authenticated" && expiryValid
        }.getOrDefault(false)
    }

}
