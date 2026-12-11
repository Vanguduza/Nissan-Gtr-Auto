package co.zw.nissangtr.management.rpc

import java.time.Instant
import java.time.LocalDate
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class BiAdvisoryModelsTest {
    @Test fun monthlyWindowsAndAnnualBacktest() {
        val now=Instant.parse("2026-12-11T08:00:00Z")
        val ranges=BiForecastModel.monthlyRanges(now,36,now)
        assertEquals("2023-11-30T22:00:00Z",ranges.first().from); assertEquals("2026-11-30T22:00:00Z",ranges.last().to)
        assertTrue(ranges.zipWithNext().all { (a,b) -> a.to==b.from })
        val shape=listOf(21.0,34.0,52.0,67.0,90.0,88.0,73.0,54.0,39.0,43.0,59.0,100.0)
        val points=(0 until 36).map { BiHistoryPoint(LocalDate.of(2023,12,1).plusMonths(it.toLong()),shape[it%12]) }
        val model=BiForecastModel.forecast(points,BiBucket.MONTH,6)!!
        assertEquals("Annual seasonal pattern",model.method); assertEquals(0.0,model.mae,0.0)
        assertNull(BiForecastModel.forecast(points.filterIndexed { i,_ -> i!=8 },BiBucket.MONTH,6))
    }
    @Test fun historyRejectsMissingObservationsAndTruncation() {
        val rows=JsonArray((0 until 14).map { i -> buildJsonObject {
            put("group",buildJsonObject { put("day",LocalDate.of(2026,10,1).plusDays(i.toLong()).toString()); put("currency","USD") }); put("values",buildJsonObject { put("revenue",i) }); put("observations",buildJsonObject { put("revenue",2) }); put("source_rows",2)
        } })
        val raw=buildJsonObject { put("version","bi-v1"); put("dataset","invoices"); put("metrics",JsonArray(listOf(JsonPrimitive("revenue")))); put("metric_definitions",buildJsonObject { put("revenue",buildJsonObject { put("reduce","sum") }) }); put("group_by",JsonArray(listOf(JsonPrimitive("day"),JsonPrimitive("currency")))); put("from","2026-09-30T22:00:00Z"); put("to","2026-10-14T22:00:00Z"); put("rows",rows); put("total_groups",14); put("limit",25); put("offset",0); put("filters",JsonArray(emptyList())); put("having",JsonArray(emptyList())) }
        val now=Instant.parse("2026-10-15T10:00:00Z")
        assertEquals(14,BiForecastModel.history(listOf(raw),"revenue",now)?.series?.single()?.points?.size)
        assertNull(BiForecastModel.history(listOf(JsonObject(raw+("total_groups" to JsonPrimitive(15)))),"revenue",now))
        val partial=JsonArray(listOf(JsonObject(biObject(rows.first())+("source_rows" to JsonPrimitive(3))))+rows.drop(1))
        assertTrue(BiForecastModel.history(listOf(JsonObject(raw+("rows" to partial))),"revenue",now)!!.series.isEmpty())
    }
    @Test fun scenarioMatchesAdvisoryWebMath() {
        val x=BiScenarioInput(100.0,20.0,10.0,200.0,10.0,20.0,0.0,50.0,30.0,20.0,8.0)
        val r=biScenario(x)!!
        assertEquals(800.0,r.baseline.profit,1e-9); assertEquals(760.0,r.scenario.profit,1e-9); assertEquals(-40.0,r.profitChange,1e-9); assertEquals(20.0,r.stockShortfall,1e-9); assertEquals(160.0,r.procurementOutlay,1e-9)
        assertNull(biScenario(x.copy(discountPct=101.0)))
    }
}
