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
}
