package co.zw.nissangtr.delivery.rpc

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlin.math.*

/** Only the offered courier can read this record; the server controls the deadline. */
@Serializable
data class DeliveryOffer(
    @SerialName("offer_id") val offerId: String,
    @SerialName("job_id") val jobId: String,
    @SerialName("document_number") val documentNumber: String? = null,
    @SerialName("expires_at") val expiresAt: String,
    @SerialName("pickup_lat") val pickupLat: Double? = null,
    @SerialName("pickup_lng") val pickupLng: Double? = null,
    @SerialName("dropoff_lat") val dropoffLat: Double? = null,
    @SerialName("dropoff_lng") val dropoffLng: Double? = null,
) {
    /** Straight-line pickup-to-drop-off distance, not a promised route or ETA. */
    fun approximateDistanceKm(): Double? {
        val a = pickupLat ?: return null
        val b = pickupLng ?: return null
        val c = dropoffLat ?: return null
        val d = dropoffLng ?: return null
        if (listOf(a,b,c,d).any { !it.isFinite() } || abs(a)>90 || abs(c)>90 || abs(b)>180 || abs(d)>180) return null
        val lat1 = Math.toRadians(a)
        val lat2 = Math.toRadians(c)
        val h = sin((lat2-lat1)/2).pow(2) + cos(lat1)*cos(lat2)*sin(Math.toRadians(d-b)/2).pow(2)
        return 6371.0*2*asin(sqrt(h.coerceIn(0.0,1.0)))
    }
}

enum class DeliveryOfferDecision(val wire: String) { ACCEPT("accept"), REJECT("reject") }

@Serializable
data class DeliveryOfferResponse(
    val state: String,
    @SerialName("assignee_driver_id") val assigneeDriverId: String? = null,
) {
    fun acceptedFor(userId: String): Boolean = state == "accept" && assigneeDriverId == userId
    fun messageFor(userId: String): String = when {
        acceptedFor(userId) -> "Delivery accepted"
        state == "reject" -> "Offer declined or no longer eligible"
        state == "timeout" -> "Offer expired"
        state == "cancelled" || state == "closed" || state == "accept" -> "Offer is no longer available"
        else -> "Offer response not confirmed; refresh and try again"
    }
}

