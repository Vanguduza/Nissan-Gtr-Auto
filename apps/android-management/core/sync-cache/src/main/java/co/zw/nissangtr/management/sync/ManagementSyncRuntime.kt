package co.zw.nissangtr.management.sync

import android.content.Context
import kotlinx.coroutines.CancellationException
import java.util.UUID

/** Actual Auth-session snapshot, supplied by the app's current session owner. */
class ManagementSyncPrincipal(
    val subject: UUID,
    val session: UUID,
    val role: String,
    val bearer: String,
) {
    internal val identity get() = SyncIdentity(subject, session, role)
    internal fun toCurrentSession() = CurrentSyncSession(identity, bearer)
}

data class SyncedWarehouse(val id: String, val code: String, val name: String)

/** Only the owner of the active authenticated session may run or read this cache. */
class ManagementSyncRuntime(
    context: Context,
    origin: String,
    current: suspend () -> ManagementSyncPrincipal?,
) {
    private val owner = ManagementReadSyncSession(context.applicationContext, origin, { current()?.toCurrentSession() })

    suspend fun run(principal: ManagementSyncPrincipal) = owner.run(principal.identity)

    /** Null means unavailable: callers retain their ordinary authorized RPC read path. */
    suspend fun warehousesOrNull(): List<SyncedWarehouse>? = try {
        owner.readRows("warehouses", limit = 50, sortBy = "code").map { row ->
            SyncedWarehouse(checkNotNull(row["id"]), checkNotNull(row["code"]), checkNotNull(row["name"]))
        }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }
}
