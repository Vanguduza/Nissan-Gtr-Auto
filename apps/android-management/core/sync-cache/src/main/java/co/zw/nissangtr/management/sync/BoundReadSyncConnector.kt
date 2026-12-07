package co.zw.nissangtr.management.sync

import android.util.Base64
import com.powersync.PowerSyncDatabase
import com.powersync.connectors.PowerSyncBackendConnector
import com.powersync.connectors.PowerSyncCredentials
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.URI
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import java.util.UUID

internal data class SyncIdentity(val subject: UUID, val session: UUID, val role: String) {
    init { require(role in setOf("admin", "sales", "warehouse", "finance", "dispatcher")) }
}

// The caller must read the current real Auth session, not a remembered user or email.
internal class CurrentSyncSession(val identity: SyncIdentity, val bearer: String)

internal class SyncCredentialResponse(val endpoint: String, val token: String, val expiresAt: Long)

internal fun interface SyncCredentialTransport {
    suspend fun request(session: CurrentSyncSession): SyncCredentialResponse?
}

internal object HttpsSyncCredentialTransport : SyncCredentialTransport {
    private const val ISSUER = "https://api.nissangtrauto.co.zw/sync/credentials"

    override suspend fun request(session: CurrentSyncSession): SyncCredentialResponse? = withContext(Dispatchers.IO) {
        val connection = URL(ISSUER).openConnection() as HttpsURLConnection
        try {
            connection.requestMethod = "POST"
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 8000
            connection.readTimeout = 8000
            connection.useCaches = false
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            connection.setRequestProperty("Authorization", "Bearer " + session.bearer)
            val payload = JSONObject().put("role", session.identity.role).toString().toByteArray(Charsets.UTF_8)
            connection.setFixedLengthStreamingMode(payload.size)
            connection.outputStream.use { it.write(payload) }
            when (connection.responseCode) {
                401, 403 -> null
                200 -> {
                    val bytes = connection.inputStream.use { input ->
                        val output = java.io.ByteArrayOutputStream()
                        val buffer = ByteArray(4096)
                        while (true) {
                            val n = input.read(buffer)
                            if (n < 0) break
                            check(output.size() + n <= 24576) { "Invalid sync credential response" }
                            output.write(buffer, 0, n)
                        }
                        output.toByteArray()
                    }
                    val body = JSONObject(bytes.toString(Charsets.UTF_8))
                    SyncCredentialResponse(body.getString("endpoint"), body.getString("token"), body.getLong("expires_at"))
                }
                else -> error("Sync authorization unavailable")
            }
        } finally {
            connection.disconnect()
        }
    }
}

/** Read-only connector. Local SQL mutation uploads are deliberately prohibited. */
internal class BoundReadSyncConnector(
    private val identity: SyncIdentity,
    expectedOrigin: String,
    private val currentSession: suspend () -> CurrentSyncSession?,
    private val transport: SyncCredentialTransport = HttpsSyncCredentialTransport,
    private val now: () -> Long = { System.currentTimeMillis() / 1000 },
) : PowerSyncBackendConnector() {
    private val origin = URI(expectedOrigin).also {
        require(it.scheme == "https" && it.host?.endsWith(".nissangtrauto.co.zw") == true &&
            it.host != "api.nissangtrauto.co.zw" && it.port == -1 &&
            it.userInfo == null && it.query == null && it.fragment == null &&
            it.rawPath.orEmpty().isEmpty())
    }.toString()

    @Volatile
    private var authorizedUntil: Long = 0

    fun isLeaseCurrent(): Boolean = authorizedUntil > now()

    override suspend fun fetchCredentials(): PowerSyncCredentials? {
        authorizedUntil = 0
        val session = currentSession() ?: return null
        if (session.identity != identity) return null
        val response = transport.request(session) ?: return null
        if (currentSession()?.identity != identity) return null
        require(response.endpoint == origin) { "Unexpected sync origin" }
        val parts = response.token.split('.')
        require(response.token.length <= 16384 && parts.size == 3 &&
            parts.all { it.matches(Regex("[A-Za-z0-9_-]+")) }) { "Invalid sync credential" }
        val claims = JSONObject(String(Base64.decode(parts[1], Base64.URL_SAFE or Base64.NO_WRAP), Charsets.UTF_8))
        val time = now()
        // This is local binding validation, not signature verification. The enrolled sync service
        // independently verifies the dedicated signing key and audience.
        require(claims.getString("sub") == identity.subject.toString() &&
            claims.getString("gtr_sync_role") == identity.role &&
            claims.getString("gtr_sync_scope") == "management-read-v1" &&
            claims.getString("iss") == "https://api.nissangtrauto.co.zw/sync/credentials" &&
            claims.getString("aud") == "gtr-management-sync-v1" &&
            claims.getLong("exp") == response.expiresAt &&
            response.expiresAt in (time + 1)..(time + 300)) { "Sync credential binding mismatch" }
        authorizedUntil = response.expiresAt
        return PowerSyncCredentials(endpoint = origin, token = response.token)
    }

    override suspend fun getCredentialsCached(): PowerSyncCredentials? {
        if (currentSession()?.identity != identity) {
            authorizedUntil = 0
            invalidateCredentials()
            return null
        }
        if (!isLeaseCurrent()) invalidateCredentials()
        val credentials = super.getCredentialsCached()
        if (currentSession()?.identity != identity) {
            authorizedUntil = 0
            invalidateCredentials()
            return null
        }
        return credentials
    }

    override suspend fun uploadData(database: PowerSyncDatabase) {
        check(database.getCrudBatch() == null) { "Management sync is read-only; use authorized RPC intents" }
    }
}
