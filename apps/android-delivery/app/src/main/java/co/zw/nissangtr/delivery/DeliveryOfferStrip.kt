package co.zw.nissangtr.delivery

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import co.zw.nissangtr.delivery.rpc.DeliveryOffer
import co.zw.nissangtr.delivery.rpc.DeliveryOfferDecision
import co.zw.nissangtr.delivery.rpc.RpcClient
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** Nonmodal, foreground-only offer inbox; never interrupt a payment/POD detail screen.
 * The server, not the handset clock, decides whether a response is still valid.
 */
@Composable
internal fun DeliveryOfferStrip(rpc: RpcClient, onAccepted: () -> Unit) {
    val uid = rpc.currentUserId() ?: return
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    val acceptedCallback by rememberUpdatedState(onAccepted)
    var offer by remember(uid) { mutableStateOf<DeliveryOffer?>(null) }
    var message by remember(uid) { mutableStateOf<String?>(null) }
    var submitting by remember(uid) { mutableStateOf(false) }
    var revision by remember(uid) { mutableStateOf(0L) }
    LaunchedEffect(uid, lifecycle, rpc) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            try {
                while (isActive) {
                    val observedRevision = revision
                    try {
                        val next = rpc.listMyDeliveryOffers().firstOrNull()
                        if (rpc.currentUserId() == uid && !submitting && revision == observedRevision) {
                            offer = next
                        }
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        if (revision == observedRevision && !submitting && offer != null) {
                            offer = null
                            message = "Could not refresh the offer. Retrying."
                        }
                    }
                    delay(2000)
                }
            } finally {
                // Do not display an old user's or expired offer on resume.
                offer = null
                revision++
            }
        }
    }
    fun respond(current: DeliveryOffer, decision: DeliveryOfferDecision) {
        if (submitting || rpc.currentUserId() != uid || offer?.offerId != current.offerId) return
        submitting = true
        revision++
        scope.launch {
            try {
                val result = rpc.respondDeliveryOffer(current.offerId, decision)
                if (rpc.currentUserId() == uid) {
                    message = result.messageFor(uid)
                    offer = null
                    if (result.acceptedFor(uid)) acceptedCallback()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                message = "Response not confirmed. Refreshing the server state."
                offer = null
                if (rpc.currentUserId() == uid) acceptedCallback()
            } finally {
                revision++
                submitting = false
            }
        }
    }
    val current = offer
    val currentMessage = message
    if (current == null && currentMessage == null) return
    Surface(
        modifier = Modifier.statusBarsPadding().fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
        shape = MaterialTheme.shapes.medium,
        tonalElevation = 3.dp,
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (current != null) {
                Text("New delivery offer", style = MaterialTheme.typography.titleMedium)
                Text(current.documentNumber ?: "Delivery " + current.jobId.take(8))
                val distance = current.approximateDistanceKm()
                if (distance != null) Text("Approx. %.1f km pickup to drop-off (straight line)".format(distance))
                val deadline = runCatching {
                    OffsetDateTime.parse(current.expiresAt).atZoneSameInstant(ZoneId.systemDefault())
                        .format(DateTimeFormatter.ofPattern("HH:mm:ss"))
                }.getOrNull()
                Text(deadline?.let { "Respond by " + it + " (server deadline)" } ?: "Respond before the server deadline",
                    style = MaterialTheme.typography.bodySmall)
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    TextButton(onClick = { respond(current, DeliveryOfferDecision.REJECT) }, enabled = !submitting) {
                        Text("Decline")
                    }
                    Button(onClick = { respond(current, DeliveryOfferDecision.ACCEPT) }, enabled = !submitting) {
                        Text(if (submitting) "Sending…" else "Accept")
                    }
                }
            }
            if (currentMessage != null) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(currentMessage, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                    TextButton(onClick = { message = null }) { Text("Dismiss") }
                }
            }
        }
    }
}

