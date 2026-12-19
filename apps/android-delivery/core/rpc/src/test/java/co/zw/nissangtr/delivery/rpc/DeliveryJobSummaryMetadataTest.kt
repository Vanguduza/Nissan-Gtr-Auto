package co.zw.nissangtr.delivery.rpc

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DeliveryJobSummaryMetadataTest {
    private fun baseJob(
        orderDocumentNumber: String? = null,
        pickupWarehouseName: String? = null,
    ) = DeliveryJobSummary(
        id = "job-12345678",
        deliveryNoteId = "dn-1",
        documentNumber = "DN-00001",
        status = "dispatched",
        dropoffLat = -17.8252,
        dropoffLng = 31.0335,
        etaAt = null,
        etaSeconds = null,
        notes = null,
        routeSequence = 1,
        reattemptOf = null,
        failureReasonCode = null,
        podPhotoPath = null,
        podSignaturePath = null,
        assigneeUserId = "driver-1",
        orderDocumentNumber = orderDocumentNumber,
        pickupWarehouseName = pickupWarehouseName,
    )

    @Test
    fun `defaults preserve null metadata for snapshot stability`() {
        val job = baseJob()
        assertNull(job.orderDocumentNumber)
        assertNull(job.pickupWarehouseName)
    }

    @Test
    fun `carries simplified order reference and warehouse pickup name`() {
        val shop = baseJob(orderDocumentNumber = "gtr000123", pickupWarehouseName = "Shop Stock")
        assertEquals("gtr000123", shop.orderDocumentNumber)
        assertEquals("Shop Stock", shop.pickupWarehouseName)

        val remote = baseJob(orderDocumentNumber = "gtr000124", pickupWarehouseName = "Warehouse 2 (Remote)")
        assertEquals("gtr000124", remote.orderDocumentNumber)
        assertEquals("Warehouse 2 (Remote)", remote.pickupWarehouseName)
    }
}
