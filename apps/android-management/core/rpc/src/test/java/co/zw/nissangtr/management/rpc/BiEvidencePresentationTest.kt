package co.zw.nissangtr.management.rpc

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class BiEvidencePresentationTest {
    private fun raw() = Json.parseToJsonElement("""{
        "version":"bi-v1","dataset":"invoices","label":"Sales","metrics":["revenue","average"],"group_by":["currency","oem"],"comparison":true,"total_groups":4,"offset":0,"limit":25,
        "metric_definitions":{"revenue":{"label":"Revenue","unit":"money","reduce":"sum","requires":["currency"]},"average":{"label":"Mean units","unit":"quantity","reduce":"avg","requires":["oem","uom"]}},
        "rows":[
          {"group":{"currency":"USD","oem":" =1+2","uom":"EA"},"values":{"revenue":-5,"average":2.5},"previous_values":{"revenue":10,"average":0},"source_rows":3,"previous_source_rows":1,"observations":{"average":2}},
          {"group":{"currency":"ZiG","oem":"X,\"Q\"","uom":"BOX"},"values":{"revenue":100,"average":3},"previous_values":{"revenue":80,"average":2},"source_rows":4,"observations":{"average":4}},
          {"group":{"currency":"USD","oem":"Y","uom":"EA"},"values":{"revenue":null,"average":null},"source_rows":0},
          {"group":{"oem":"Z","uom":"EA"},"values":{"revenue":20},"source_rows":1}
        ]}""")
    @Test fun unitsAndInclusiveDates() {
        val g=buildJsonObject { put("currency","USD"); put("uom","EA") }
        assertEquals("12.5 USD",biEvidenceValue(JsonPrimitive(12.5),buildJsonObject{put("unit","money")},g))
        assertEquals("2.25 EA",biEvidenceValue(JsonPrimitive(2.25),buildJsonObject{put("unit","quantity")},g))
        assertEquals("-3%",biEvidenceValue(JsonPrimitive(-3),buildJsonObject{put("unit","%")},g))
        assertEquals("Not available",biEvidenceValue(JsonNull,JsonObject(emptyMap()),g))
        assertEquals("1 Dec 2026",biEvidenceDate(JsonPrimitive("2026-12-01T22:00:00Z"),true))
        assertEquals("2 Dec 2026",biEvidenceDate(JsonPrimitive("2026-12-01T22:00:00Z")))
    }
    @Test fun chartsSeparateCurrenciesAndOmitMissingObservations() {
        val r=BiDisplayResult.parse(raw())!!; val groups=biEvidenceBars(r,"revenue")
        assertEquals(setOf("USD","ZiG"),groups.map{it.title}.toSet())
        assertEquals(2,groups.sumOf{it.bars.size}); assertEquals(-5.0,groups.first{it.title=="USD"}.bars.single().value,0.0)
        assertEquals(2,biEvidenceBars(r,"average").sumOf{it.bars.size})
    }
    @Test fun csvPreservesSignsAndEvidenceButNeutralizesFormulas() {
        val csv=biEvidenceCsv(raw())!!; val lines=csv.split("\r\n")
        assertEquals(5,lines.size); assertTrue(lines.first().contains("Mean units observations")); assertTrue(lines.first().contains("Previous source rows"))
        assertTrue(lines[1].contains("\"' =1+2\"")); assertTrue(lines[1].contains("\"-5\"")); assertTrue(lines[1].contains("\"-150.0\"")); assertTrue(lines[2].contains("\"X,\"\"Q\"\"\""))
        assertNull(biEvidenceCsv(JsonObject(emptyMap())))
    }
}
