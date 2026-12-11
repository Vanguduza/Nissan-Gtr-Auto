package co.zw.nissangtr.management.rpc

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class BiWarehousePlanningTest {
    @Test fun nativeSectionsUseCanonicalPlanningEvidenceFields() {
        val required = mapOf(
            "demand_growth" to setOf("sold_30d", "sold_previous_30d", "trend_pct", "cover_days"),
            "demand_decline" to setOf("trend_pct", "sold_previous_30d"),
            "seasonal_watch" to setOf("target_month", "seasonal_index", "same_month_last_year", "same_month_two_years_ago"),
            "stocking_patterns" to setOf("selling_months12", "demand_pattern"),
            "coverage_risk" to setOf("lead_days", "approved_incoming", "pending_approval", "review_qty"),
            "purchase_pipeline" to setOf("overdue_incoming", "next_due", "unknown_uom_lines", "undated_lines"),
            "aged_stock" to setOf("aged_units", "oldest_batch", "sold_90d")
        )
        assertEquals(required.keys, BiWarehousePlanning.sections.map { it.key }.toSet())
        for (section in BiWarehousePlanning.sections) {
            assertTrue(section.columns.map { it.first }.containsAll(required.getValue(section.key)))
            assertEquals(section.columns.size, section.columns.map { it.first }.distinct().size)
        }
    }
    @Test fun missingEvidenceIsNotInvented() {
        val missing = JsonObject(emptyMap())
        assertEquals("Check first", BiWarehousePlanning.value(missing, "review_qty"))
        assertEquals("Not available", BiWarehousePlanning.value(missing, "trend_pct"))
        assertEquals("New demand", BiWarehousePlanning.value(buildJsonObject { put("trend", "new_demand") }, "trend_pct"))
        assertEquals("0", BiWarehousePlanning.value(buildJsonObject { put("review_qty", 0) }, "review_qty"))
        assertEquals("Insufficient evidence for a stocking recommendation.", BiWarehousePlanning.stockingAdvice(missing))
        assertTrue(BiWarehousePlanning.stockingAdvice(buildJsonObject { put("demand_pattern", "intermittent") }).contains("retain critical parts"))
    }
    @Test fun candidateListsAreBoundedAndRejectMalformedRows() {
        val section = BiWarehousePlanning.sections.first()
        val p = buildJsonObject { put(section.key, JsonArray(listOf(JsonNull) + (1..30).map { buildJsonObject { put("oem", "PART-$it") } })) }
        assertEquals(25, section.displayRows(p).size)
        assertEquals("PART-1", biString(section.displayRows(p).first()["oem"]))
        assertTrue(section.displayRows(JsonObject(emptyMap())).isEmpty())
    }
}
