package co.zw.nissangtr.management.rpc

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test

class BusinessIntelligenceTest {
    @Test fun specialistVisibilityMatchesStaffModulePolicy() {
        assertEquals(BiSkill.entries.toList(), BiSkill.visible(listOf("admin"), listOf("pos")))
        assertTrue(BiSkill.visible(listOf("unknown"), emptyList()).isEmpty())
        assertEquals(listOf(BiSkill.HR), BiSkill.visible(listOf("hr"), listOf("hr")))
        assertTrue(BiSkill.visible(listOf("warehouse"), listOf("finance")).isEmpty())
        assertEquals(setOf(BiSkill.STOCK, BiSkill.WAREHOUSE), BiSkill.visible(listOf("warehouse"), listOf("warehouse")).toSet())
    }
    @Test fun harareCalendarAndDateBounds() {
        val p = BiPeriod.inclusive("2026-12-01", "2026-12-01")
        assertEquals("2026-11-30T22:00:00Z", p.from)
        assertEquals("2026-12-01T22:00:00Z", p.to)
        assertEquals(JsonPrimitive("finance"), p.args(BiSkill.FINANCE)["p_scope"])
        assertTrue(runCatching { p.args(BiSkill.WAREHOUSE) }.isFailure)
        assertTrue(runCatching { BiPeriod.inclusive("2025-01-01", "2026-12-01") }.isFailure)
        assertTrue(runCatching { BiPeriod.inclusive("2026-12-02", "2026-12-01") }.isFailure)
    }
    @Test fun queryResultsAreBoundedAndEmptyIsNotZero() {
        val raw = Json.parseToJsonElement("""{"version":"bi-v1","label":"Sales","metrics":["total"],"group_by":["currency"],"rows":[],"total_groups":0,"limit":25,"offset":0}""")
        val result = BiDisplayResult.parse(raw)!!
        assertEquals(0, result.total); assertTrue(result.rows.isEmpty())
        assertNull(BiDisplayResult.parse(Json.parseToJsonElement("""{"version":"fake","rows":[]}""")))
        assertNull(BiDisplayResult.parse(Json.parseToJsonElement("""{"version":"bi-v1","metrics":["total"],"rows":[{}],"total_groups":0}""")))
        assertEquals("Not available", biValue(null))
        assertNull(biText(JsonPrimitive("{raw json}")))
    }
}
