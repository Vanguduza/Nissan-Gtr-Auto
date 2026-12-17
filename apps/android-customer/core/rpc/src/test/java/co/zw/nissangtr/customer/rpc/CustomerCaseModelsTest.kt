package co.zw.nissangtr.customer.rpc

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class CustomerCaseModelsTest {
    private val row = CustomerCaseSummary(
        id = "00000000-0000-4000-8000-000000000001",
        kind = "return",
        status = "requested",
        updatedAt = "2026-12-16T11:00:00+00:00",
        invoiceId = "00000000-0000-4000-8000-000000000002",
    )

    @Test fun acceptsBoundedCustomerCaseAndKnownStatus() {
        assertEquals(listOf(row), validateCustomerCases(listOf(row), CustomerCaseKind.RETURN, 25))
        assertEquals("Requested — awaiting staff review", row.statusLabel())
        assertEquals("Open — awaiting review", row.copy(kind = "warranty", status = "open").statusLabel())
        assertEquals(emptyList<CustomerCaseSummary>(), validateCustomerCases(emptyList(), CustomerCaseKind.WARRANTY, 25))
    }

    @Test fun rejectsMismatchedMalformedDuplicateAndUnknownCaseRows() {
        for (bad in listOf(row.copy(kind = "warranty"), row.copy(id = "bad"), row.copy(invoiceId = "bad"),
            row.copy(updatedAt = "bad"), row.copy(status = "unknown"))) {
            assertThrows(IllegalArgumentException::class.java) { validateCustomerCases(listOf(bad), CustomerCaseKind.RETURN, 25) }
        }
        assertThrows(IllegalArgumentException::class.java) { validateCustomerCases(listOf(row, row), CustomerCaseKind.RETURN, 25) }
        assertThrows(IllegalArgumentException::class.java) { validateCustomerCases(listOf(row), CustomerCaseKind.RETURN, 0) }
    }

    @Test fun validatesBoundedReturnSubmissionLinesAndRecoveryStatuses() {
        val lineId1 = "00000000-0000-4000-8000-000000000011"
        val lineId2 = "00000000-0000-4000-8000-000000000012"
        val valid = listOf(
            CustomerReturnLineRequest(lineId1, 2.0),
            CustomerReturnLineRequest(lineId2, 1.125),
        )
        assertEquals(valid, validateCustomerReturnLines(valid))
        assertEquals(
            CustomerReturnAbandonResult.Abandoned,
            parseCustomerReturnAbandonResult("abandoned", null),
        )
        assertEquals(
            CustomerReturnAbandonResult.Confirmed(lineId1),
            parseCustomerReturnAbandonResult("confirmed", lineId1.uppercase()),
        )

        val badLists = listOf(
            emptyList(),
            List(51) { i -> CustomerReturnLineRequest("00000000-0000-4000-8000-${(i + 1).toString().padStart(12, '0')}", 1.0) },
            listOf(CustomerReturnLineRequest("not-a-uuid", 1.0)),
            listOf(CustomerReturnLineRequest(lineId1, 1.0), CustomerReturnLineRequest(lineId1.uppercase(), 2.0)),
            listOf(CustomerReturnLineRequest(lineId1, 0.0)),
            listOf(CustomerReturnLineRequest(lineId1, -1.0)),
            listOf(CustomerReturnLineRequest(lineId1, Double.NaN)),
            listOf(CustomerReturnLineRequest(lineId1, 1_000_000_000.1)),
            listOf(CustomerReturnLineRequest(lineId1, 1.1234)),
        )
        for (bad in badLists) {
            assertThrows(IllegalArgumentException::class.java) { validateCustomerReturnLines(bad) }
        }
        for ((status, cid) in listOf(
            "unknown" to null,
            "confirmed" to null,
            "confirmed" to "bad-uuid",
            "abandoned" to lineId1,
        )) {
            assertThrows(IllegalArgumentException::class.java) { parseCustomerReturnAbandonResult(status, cid) }
        }
    }
}
