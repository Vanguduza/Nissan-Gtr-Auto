package co.zw.nissangtr.management.sync

import android.content.Context
import android.util.Base64
import com.powersync.PowerSyncDatabase
import com.powersync.encryption.AndroidEncryptedDatabaseFactory
import com.powersync.encryption.Key
import com.powersync.sync.SyncOptions
import com.powersync.sync.SyncClientConfiguration
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancel
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.nio.file.Files
import java.security.SecureRandom

/**
 * A disposable read cache, separate from the durable POS RPC-intent outbox.
 * Keys live only for this cache's lifetime; no reusable passphrase is persisted.
 * This component deliberately does not connect or issue credentials.
 */
internal class EncryptedManagementCache private constructor(
    private val directory: File,
    private val scope: CoroutineScope,
    private val db: PowerSyncDatabase,
) {
    private val lock = Mutex()
    private var closed = false

    /** Called only by a session owner after the replacement sync origin is enrolled. */
    suspend fun startReadSync(identity: SyncIdentity, connector: BoundReadSyncConnector) = lock.withLock {
        check(!closed)
        val streams = ManagementSyncSchema.streamsFor(identity.role)
        require(streams.isNotEmpty())
        checkNotNull(connector.getCredentialsCached()) { "Management sync not authorized" }
        for (stream in streams) db.syncStream(stream).subscribe()
        db.connect(
            connector = connector,
            options = SyncOptions(
                includeDefaultStreams = false,
                clientConfiguration = SyncClientConfiguration.ExtendedConfig { followRedirects = false },
            ),
        )
    }

    suspend fun readCount(table: String): Long = lock.withLock {
        check(!closed)
        require(table in ManagementSyncSchema.schema.tables.map { it.name })
        db.get("SELECT count(*) AS n FROM " + table) { checkNotNull(it.getLong(0)) }
    }

    suspend fun readRows(table: String, limit: Int, offset: Int, sortBy: String = "id"): List<Map<String, String?>> = lock.withLock {
        check(!closed)
        require(limit in 1..500 && offset >= 0)
        val definition = ManagementSyncSchema.schema.tables.singleOrNull { it.name == table }
            ?: error("Unknown management sync table")
        val columns = listOf("id") + definition.columns.map { it.name }
        require(sortBy in columns)
        db.getAll(
            "SELECT " + columns.joinToString(",") + " FROM " + table + " ORDER BY " + sortBy + ", id LIMIT ? OFFSET ?",
            parameters = listOf(limit, offset),
        ) { row -> columns.mapIndexed { index, column -> column to row.getString(index) }.toMap() }
    }

    suspend fun awaitFirstSync() = db.waitForFirstSync()

    suspend fun destroy() = withContext(NonCancellable + Dispatchers.IO) {
        lock.withLock {
            if (closed) return@withLock
            closed = true
            try {
                db.disconnectAndClear(clearLocal = true, soft = false)
            } finally {
                try { db.close() }
                finally {
                    scope.cancel()
                    check(directory.deleteRecursively()) { "Sync cache cleanup failed" }
                }
            }
        }
    }

    companion object {
        suspend fun create(context: Context): EncryptedManagementCache = withContext(Dispatchers.IO) {
            val root = File(context.noBackupFilesDir, "management-sync-read-cache")
            check(root.isDirectory || root.mkdirs())
            val dir = Files.createTempDirectory(root.toPath(), "session-").toFile()
            val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
            val bytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
            val passphrase = try {
                Base64.encodeToString(bytes, Base64.NO_WRAP)
            } finally {
                bytes.fill(0)
            }
            val db = PowerSyncDatabase(
                factory = AndroidEncryptedDatabaseFactory(context.applicationContext, Key.Passphrase(passphrase)),
                schema = ManagementSyncSchema.schema,
                dbFilename = "read-cache.db",
                dbDirectory = dir.absolutePath,
                scope = scope,
            )
            try {
                db.get("SELECT count(*) FROM stock_levels") { checkNotNull(it.getLong(0)) }
                EncryptedManagementCache(dir, scope, db)
            } catch (e: Throwable) {
                withContext(NonCancellable) {
                    try { db.close() } finally {
                        scope.cancel()
                        dir.deleteRecursively()
                    }
                }
                throw e
            }
        }
    }
}
