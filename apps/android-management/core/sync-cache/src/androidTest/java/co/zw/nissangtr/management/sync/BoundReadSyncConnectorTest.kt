package co.zw.nissangtr.management.sync

import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class BoundReadSyncConnectorTest {
    private val identity = SyncIdentity(UUID.randomUUID(), UUID.randomUUID(), "sales")
    private val origin = "https://sync-fixture.nissangtrauto.co.zw"
    private val time = 1800000000L
    private val session = CurrentSyncSession(identity, "synthetic-session")
    private fun b64(value: String): String =
        Base64.encodeToString(value.toByteArray(Charsets.UTF_8), Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    private fun response(subject: UUID = identity.subject, role: String = identity.role,
                         expires: Long = time + 120, endpoint: String = origin): SyncCredentialResponse {
        val claims = JSONObject().put("sub", subject.toString()).put("gtr_sync_role", role)
            .put("gtr_sync_scope", "management-read-v1")
            .put("iss", "https://api.nissangtrauto.co.zw/sync/credentials")
            .put("aud", "gtr-management-sync-v1").put("exp", expires)
        return SyncCredentialResponse(endpoint, b64("{}") + "." + b64(claims.toString()) + ".fixture", expires)
    }

    @Test fun matchingIdentityAndBoundedResponseAreAccepted() = runBlocking {
        val result = response()
        val connector = BoundReadSyncConnector(identity, origin, { session },
            SyncCredentialTransport { assertSame(session, it); result }, { time })
        val creds = connector.fetchCredentials()
        assertEquals(origin, creds?.endpoint)
        assertEquals(result.token, creds?.token)
    }

    @Test fun missingOrChangedSessionNeverReceivesACredential() = runBlocking {
        val other = CurrentSyncSession(identity.copy(session = UUID.randomUUID()), "synthetic-other")
        for (current in listOf(null, other)) {
            val connector = BoundReadSyncConnector(identity, origin, { current },
                SyncCredentialTransport { error("Unexpected transport call") }, { time })
            assertNull(connector.fetchCredentials())
        }
        var current = session
        val connector = BoundReadSyncConnector(identity, origin, { current },
            SyncCredentialTransport { current = other; response() }, { time })
        assertNull(connector.fetchCredentials())
    }

    @Test fun foreignRoleSubjectOriginOrExpiryIsRejected() = runBlocking {
        for (invalid in listOf(response(subject = UUID.randomUUID()), response(role = "admin"),
            response(expires = time), response(expires = time + 301), response(endpoint = "https://other.invalid"))) {
            val connector = BoundReadSyncConnector(identity, origin, { session },
                SyncCredentialTransport { invalid }, { time })
            assertTrue(runCatching { connector.fetchCredentials() }.isFailure)
        }
        val denied = BoundReadSyncConnector(identity, origin, { session }, SyncCredentialTransport { null }, { time })
        assertNull(denied.fetchCredentials())
    }

    @Test fun cachedCredentialsCannotSurviveAnIdentityTransition() = runBlocking {
        var current: CurrentSyncSession? = session
        var clock = time
        val connector = BoundReadSyncConnector(identity, origin, { current },
            SyncCredentialTransport { response() }, { clock })
        assertNotNull(connector.getCredentialsCached())
        assertTrue(connector.isLeaseCurrent())
        clock += 121
        assertFalse(connector.isLeaseCurrent())
        current = null
        assertNull(connector.getCredentialsCached())
        assertFalse(connector.isLeaseCurrent())
    }

    @Test fun eachRoleOnlyRequestsItsQualifiedStreams() {
        assertEquals(mapOf("admin" to 20, "sales" to 16, "warehouse" to 18,
            "finance" to 12, "dispatcher" to 12),
            listOf("admin","sales","warehouse","finance","dispatcher").associateWith {
                ManagementSyncSchema.streamsFor(it).size
            })
        assertTrue(ManagementSyncSchema.streamsFor("customer").isEmpty())
        assertFalse("management_customers" in ManagementSyncSchema.streamsFor("warehouse"))
    }
}
