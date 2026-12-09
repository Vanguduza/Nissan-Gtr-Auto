package co.zw.nissangtr.management.sync

import android.content.Context
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

/**
 * Owner of one read-cache session. The app must cancel run() on sign-out, idle lock,
 * account or selected-role transition and call it with a freshly verified identity.
 * No durable POS queue is accessed by this class.
 */
internal class ManagementReadSyncSession(
    private val context: Context,
    private val expectedOrigin: String,
    private val currentSession: suspend () -> CurrentSyncSession?,
    private val transport: SyncCredentialTransport = HttpsSyncCredentialTransport,
) {
    private data class Active(
        val identity: SyncIdentity,
        val cache: EncryptedManagementCache,
        val connector: BoundReadSyncConnector,
    )

    private val lifetime = Mutex()
    private val access = Mutex()
    private var active: Active? = null

    suspend fun run(identity: SyncIdentity) = lifetime.withLock {
        if (currentSession()?.identity != identity) return@withLock
        val connector = BoundReadSyncConnector(identity, expectedOrigin, currentSession, transport)
        if (connector.getCredentialsCached() == null) return@withLock
        var ownedCache: EncryptedManagementCache? = null
        try {
            // Retain ownership even if cancellation arrives while opening the native file.
            withContext(NonCancellable) { ownedCache = EncryptedManagementCache.create(context) }
            val cache = checkNotNull(ownedCache)
            cache.startReadSync(identity, connector)
            withTimeout(30_000) { cache.awaitFirstSync() }
            access.withLock {
                check(currentSession()?.identity == identity && connector.isLeaseCurrent()) {
                    "Management session changed"
                }
                active = Active(identity, cache, connector)
            }
            // Revalidate independently of the SDK's token refresh. Loss of network or
            // authorization destroys this read cache; the durable POS outbox is unaffected.
            while (true) {
                delay(20_000)
                if (currentSession()?.identity != identity) break
                if (connector.fetchCredentials() == null) break
            }
        } finally {
            withContext(NonCancellable) {
                access.withLock {
                    active = null
                    connector.invalidateCredentials()
                    ownedCache?.destroy()
                }
            }
        }
    }

    suspend fun readRows(table: String, limit: Int = 100, offset: Int = 0, sortBy: String = "id"): List<Map<String, String?>> =
        access.withLock {
            val session = checkNotNull(active) { "Management sync not ready" }
            fun requireLease() = check(session.connector.isLeaseCurrent()) { "Management sync lease expired" }
            check(currentSession()?.identity == session.identity) { "Management session changed" }
            requireLease()
            require("management_" + table in ManagementSyncSchema.streamsFor(session.identity.role))
            val rows = session.cache.readRows(table, limit, offset, sortBy)
            check(currentSession()?.identity == session.identity) { "Management session changed" }
            requireLease()
            rows
        }
}
