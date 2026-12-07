package co.zw.nissangtr.management.rpc

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertThrows
import org.junit.Test

class RpcClientFactoryTest {
    private val url = "https://api.nissangtrauto.co.zw"
    private val issuer = url + "/auth/v1"
    private val projectRef = "53d39b5d-bf19-4cf1-9a5b-0904192d90d1"
    private fun token(
        ref: String = projectRef,
        expiry: String = "4102444800",
        iss: String = issuer,
        audience: String = "authenticated",
        role: String = "anon",
        signature: String = "B".repeat(43),
    ): String {
        val enc = java.util.Base64.getUrlEncoder().withoutPadding()
        val header = enc.encodeToString("""{"alg":"HS256","typ":"JWT"}""".toByteArray())
        val claims = """{"role":"$role","project_ref":"$ref","iss":"$iss","aud":"$audience","exp":$expiry}"""
        return "$header.${enc.encodeToString(claims.toByteArray())}.$signature"
    }
    private val key = token()

    @Test fun productionRejectsMissingConfiguration() {
        assertThrows(IllegalArgumentException::class.java) { RpcClientFactory.create("", "") }
        assertThrows(IllegalArgumentException::class.java) { RpcClientFactory.create(url, "") }
    }

    @Test fun productionRejectsForcedFakeWrongProjectAndSecretKeys() {
        assertThrows(IllegalArgumentException::class.java) { RpcClientFactory.create(url, key, forceFake = true) }
        assertThrows(IllegalArgumentException::class.java) { RpcClientFactory.create("https://other.supabase.co", key) }
        assertThrows(IllegalArgumentException::class.java) { RpcClientFactory.create(url, "sb_secret_fixture") }
        val servicePayload = java.util.Base64.getUrlEncoder().withoutPadding()
            .encodeToString("{\"role\":\"service_role\"}".toByteArray())
        assertThrows(IllegalArgumentException::class.java) { RpcClientFactory.create(url, "header.$servicePayload.signature") }
    }

    @Test fun canonicalProductionConfigurationSelectsLive() {
        assertTrue(RpcClientFactory.isLive(url, key))
    }

    @Test fun legacyAnonKeysMustMatchProjectAndRemainUnexpired() {
        assertTrue(RpcClientFactory.isLive(url, token()))
        for (invalid in listOf(token(ref = "retired-project"), token(expiry = "1"),
            token(iss = "https://other.example.com/auth/v1"), token(audience = "other"),
            token(role = "service_role"), token(signature = "A".repeat(43)),
            "sb_publishable_" + "a".repeat(32))) {
            assertThrows(IllegalArgumentException::class.java) { RpcClientFactory.isLive(url, invalid) }
        }
    }

    @Test fun exactOriginCannotBeOverridden() {
        for (invalid in listOf(url + ":443", url + "/bad", url + "?q=1",
            url + "#bad", "https://bicyjghgdnzlnjqxzoud.supabase.co",
            "https://gylrgwqyuiwkyykardwc.supabase.co")) {
            assertThrows(IllegalArgumentException::class.java) { RpcClientFactory.isLive(invalid, key) }
        }
    }

    @Test fun legacyExpiryMustBeNumericFiniteAndPresent() {
        for (expiry in listOf("null", "true", "\"4102444800\"", "1e999", "\"1e999\"")) {
            assertThrows(IllegalArgumentException::class.java) { RpcClientFactory.isLive(url, token(expiry = expiry)) }
        }
    }

    @Test fun explicitlyAllowedDebugDemoStillWorks() {
        if (BuildConfig.DEBUG) {
            assertTrue(RpcClientFactory.create("", "", allowFake = true) is FakeRpcClient)
            assertTrue(RpcClientFactory.create(url, key, forceFake = true, allowFake = true) is FakeRpcClient)
            assertFalse(RpcClientFactory.isLive("", "", allowFake = true))
        } else {
            assertThrows(IllegalArgumentException::class.java) { RpcClientFactory.create("", "", allowFake = true) }
            assertThrows(IllegalArgumentException::class.java) { RpcClientFactory.create(url, key, forceFake = true, allowFake = true) }
        }
    }
}
