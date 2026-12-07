package co.zw.nissangtr.management

import android.util.Base64
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import co.zw.nissangtr.management.rpc.SupabaseRpcClient
import co.zw.nissangtr.management.rpc.WarehouseRef
import co.zw.nissangtr.management.sync.ManagementSyncPrincipal
import co.zw.nissangtr.management.sync.ManagementSyncRuntime
import io.github.jan.supabase.auth.status.SessionStatus
import io.github.jan.supabase.auth.user.UserSession
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference

private data class SessionKey(val subject: UUID, val session: UUID)

private fun sessionKey(session: UserSession?): SessionKey? = runCatching {
    val current = checkNotNull(session)
    val parts = current.accessToken.split('.')
    require(parts.size == 3 && current.accessToken.length <= 16384)
    val claims = JSONObject(String(Base64.decode(parts[1], Base64.URL_SAFE or Base64.NO_WRAP), Charsets.UTF_8))
    val subject = UUID.fromString(claims.getString("sub"))
    require(subject.toString() == current.user?.id)
    require(claims.getLong("exp") > System.currentTimeMillis() / 1000)
    SessionKey(subject, UUID.fromString(claims.getString("session_id")))
}.getOrNull()

// All five roles have warehouse read access. Prefer the narrower subscription
// set if multiple roles are assigned; server-side entitlement remains authoritative.
internal fun selectManagementSyncRole(roles: List<String>): String? {
    val assigned = roles.map { it.trim().lowercase(java.util.Locale.ROOT) }.toSet()
    return listOf("dispatcher", "finance", "sales", "warehouse", "admin").firstOrNull { it in assigned }
}

@Composable
internal fun ManagementSyncBinding(rpc: SupabaseRpcClient?, origin: String, enabled: Boolean) {
    if (!enabled || rpc == null || origin.isBlank()) return
    val context = LocalContext.current.applicationContext
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val role = remember(rpc, origin) { AtomicReference<String?>(null) }
    val runtime = remember(rpc, origin, context) {
        ManagementSyncRuntime(context, origin) {
            val current = rpc.auth.currentSessionOrNull()
            val key = sessionKey(current)
            val selected = role.get()
            if (current == null || key == null || selected == null) null
            else ManagementSyncPrincipal(key.subject, key.session, selected, current.accessToken)
        }
    }

    DisposableEffect(rpc, runtime) {
        rpc.setWarehouseReadCache {
            runtime.warehousesOrNull()?.map { WarehouseRef(it.id, it.code, it.name) }
        }
        onDispose {
            role.set(null)
            rpc.setWarehouseReadCache(null)
        }
    }

    LaunchedEffect(rpc, runtime, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            rpc.sessionStatus.map { status ->
                (status as? SessionStatus.Authenticated)?.session?.let(::sessionKey)
            }.distinctUntilChanged().collectLatest { key ->
                role.set(null)
                if (key == null) return@collectLatest
                try {
                    val selected = selectManagementSyncRole(rpc.listMyStaffRoles()) ?: return@collectLatest
                    val current = rpc.auth.currentSessionOrNull()
                    if (current == null || sessionKey(current) != key) return@collectLatest
                    role.set(selected)
                    runtime.run(ManagementSyncPrincipal(key.subject, key.session, selected, current.accessToken))
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    // Existing authenticated PostgREST reads remain available if sync is unavailable.
                } finally {
                    role.set(null)
                }
            }
        }
    }
}
