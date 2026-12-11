package co.zw.nissangtr.management.rpc

import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import java.text.NumberFormat
import java.util.Locale
import kotlinx.serialization.json.*

private val biDateFormat = DateTimeFormatter.ofPattern("d MMM uuuu", Locale.UK)
fun biEvidenceDate(raw: JsonElement?, inclusiveEnd: Boolean = false): String = biString(raw)?.let { value ->
    runCatching {
        val instant = OffsetDateTime.parse(value).toInstant().let { if (inclusiveEnd) it.minusNanos(1) else it }
        instant.atZone(BiPeriod.zone).format(biDateFormat)
    }.getOrNull()
} ?: "Not available"

fun biEvidenceNumber(raw: JsonElement?): Double? = (raw as? JsonPrimitive)?.doubleOrNull?.takeIf { it.isFinite() }
fun biEvidenceNumberText(value: Double?): String = if (value == null || !value.isFinite()) "Not available" else NumberFormat.getNumberInstance(Locale.US).apply { maximumFractionDigits = 4 }.format(value)
fun biEvidenceUnit(definition: JsonObject, group: JsonObject): String = when (val unit = biString(definition["unit"])) {
    "money" -> biString(group["currency"]) ?: "currency unspecified"
    "quantity" -> biString(group["uom"]) ?: "unit unspecified"
    "count", "number", null -> ""
    else -> unit
}
fun biEvidenceValue(raw: JsonElement?, definition: JsonObject, group: JsonObject): String = biEvidenceNumber(raw)?.let { n ->
    val text = biEvidenceNumberText(n); val unit = biEvidenceUnit(definition, group)
    when (unit) { "" -> text; "%" -> "$text%"; else -> "$text $unit" }
} ?: "Not available"

data class BiEvidenceBar(val title: String, val value: Double, val group: JsonObject)
data class BiEvidenceBarGroup(val title: String, val bars: List<BiEvidenceBar>)
fun biEvidenceBars(result: BiDisplayResult, metric: String): List<BiEvidenceBarGroup> {
    if (metric !in result.metrics) return emptyList()
    val def = biObject(result.definitions[metric])
    val required = (biArray(def["requires"]).mapNotNull(::biString) + when (biString(def["unit"])) { "money" -> listOf("currency"); "quantity" -> listOf("uom"); else -> emptyList() }).distinct()
    return result.rows.groupBy { row -> required.map { biString(biObject(row["group"])[it]) } }
        .entries.filter { (key, _) -> key.all { !it.isNullOrBlank() } }.take(8).mapNotNull { (key, rows) ->
            val bars = rows.take(12).mapNotNull rowLoop@ { row ->
                val group = biObject(row["group"])
                val n = biEvidenceNumber(biObject(row["values"])[metric]) ?: return@rowLoop null
                BiEvidenceBar(result.groups.joinToString(" · ") { biValue(group[it]) }.ifBlank { "Overall" }, n, group)
            }
            if (bars.isEmpty()) null else BiEvidenceBarGroup(key.filterNotNull().joinToString(" · ").ifBlank { "Overall" }, bars)
        }
}

private fun biCsvCell(value: JsonElement?): String {
    val v = value as? JsonPrimitive
    var raw = v?.contentOrNull.orEmpty()
    // Protect string cells against spreadsheet formula injection; preserve numeric signs.
    if (v?.isString == true && raw.trimStart().firstOrNull()?.let { it in listOf('=', '+', '-', '@') } == true) raw = "'" + raw
    return "\"" + raw.replace("\"", "\"\"") + "\""
}
fun biEvidenceCsv(raw: JsonElement?): String? {
    val result = BiDisplayResult.parse(raw) ?: return null
    val combined = biBool(biObject(raw)["combined"])
    val headers = result.groups.map(::biTitle) + result.metrics.flatMap { metric ->
        val def = biObject(result.definitions[metric]); val label = biString(def["label"]) ?: biTitle(metric)
        listOf(label) + (if (result.comparison) listOf("Previous $label", "$label difference", "$label change (%)") else emptyList()) +
            (if (biString(def["reduce"]) in listOf("avg", "min", "max")) listOf("$label observations") else emptyList())
    } + (if (combined) listOf("Left source rows", "Right source rows") else listOf("Source rows")) + (if (result.comparison) listOf("Previous source rows") else emptyList())
    val lines = mutableListOf(headers.joinToString(",") { biCsvCell(JsonPrimitive(it)) })
    result.rows.forEach { row ->
        val group = biObject(row["group"]); val values = biObject(row["values"]); val previous = biObject(row["previous_values"])
        val cells = result.groups.map { group[it] } + result.metrics.flatMap { metric ->
            val def = biObject(result.definitions[metric]); val a = biEvidenceNumber(values[metric]); val b = biEvidenceNumber(previous[metric]); val delta = if (a != null && b != null) a-b else null; val change = if (delta != null && b != null && b > 0) delta/b*100 else null
            listOf(values[metric]) + (if (result.comparison) listOf(previous[metric], delta?.takeIf { it.isFinite() }?.let { JsonPrimitive(it) }, change?.takeIf { it.isFinite() }?.let { JsonPrimitive(it) }) else emptyList()) +
                (if (biString(def["reduce"]) in listOf("avg", "min", "max")) listOf(biObject(row["observations"])[metric]) else emptyList())
        } + (if (combined) listOf(row["left_source_rows"], row["right_source_rows"]) else listOf(row["source_rows"])) + (if (result.comparison) listOf(row["previous_source_rows"]) else emptyList())
        lines += cells.joinToString(",") { biCsvCell(it) }
    }
    return lines.joinToString("\r\n")
}
