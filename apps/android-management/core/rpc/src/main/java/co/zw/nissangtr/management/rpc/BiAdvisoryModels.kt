package co.zw.nissangtr.management.rpc

import java.time.Instant
import java.time.LocalDate
import java.time.temporal.ChronoUnit
import kotlin.math.*
import kotlinx.serialization.json.*

enum class BiBucket(val key: String) {
    DAY("day"), WEEK("week"), MONTH("month");
    fun next(d: LocalDate) = when (this) { DAY -> d.plusDays(1); WEEK -> d.plusWeeks(1); MONTH -> d.plusMonths(1) }
    fun aligned(d: LocalDate) = when (this) { DAY -> true; WEEK -> d.dayOfWeek.value == 1; MONTH -> d.dayOfMonth == 1 }
}
data class BiHistoryPoint(val date: LocalDate, val value: Double)
data class BiForecastPoint(val date: LocalDate, val estimate: Double, val low: Double, val high: Double)
data class BiForecastResult(val method: String, val observations: Int, val holdout: Int, val mae: Double, val naiveMae: Double, val points: List<BiForecastPoint>)
data class BiHistorySeries(val label: String, val points: List<BiHistoryPoint>)
data class BiHistory(val bucket: BiBucket, val series: List<BiHistorySeries>)

object BiForecastModel {
    private data class Candidate(val name: String, val predict: (List<Double>) -> Double)
    private data class Evaluated(val candidate: Candidate, val errors: List<Double>) { val mae: Double get() = errors.average() }
    private fun linear(xs: List<Double>): Double {
        val center = (xs.size - 1) / 2.0; val mean = xs.average()
        val covariance = xs.indices.sumOf { (it - center) * (xs[it] - mean) }
        val variance = xs.indices.sumOf { (it - center).pow(2) }
        return mean + (if (variance == 0.0) 0.0 else covariance / variance) * (xs.size - center)
    }
    fun forecast(input: List<BiHistoryPoint>, bucket: BiBucket, horizon: Int, nonnegative: Boolean = false): BiForecastResult? {
        if (horizon !in 1..12 || input.size !in 14..100 || input.any { !bucket.aligned(it.date) || !it.value.isFinite() || abs(it.value) > 1e12 || (nonnegative && it.value < 0) }) return null
        val data = input.sortedBy { it.date }
        if (data.zipWithNext().any { (a, b) -> bucket.next(a.date) != b.date }) return null
        val xs = data.map { it.value }; val holdout = max(4, ceil(xs.size * 0.25).toInt()); val start = xs.size - holdout
        val candidates = mutableListOf(Candidate("Last observed value") { it.last() }, Candidate("Recent moving average") { it.takeLast(5).average() }, Candidate("Recent linear trend") { linear(it.takeLast(12)) })
        val season = when (bucket) { BiBucket.DAY -> 7; BiBucket.WEEK -> 52; BiBucket.MONTH -> 12 }
        if (start >= 2 * season) candidates.add(Candidate(when (bucket) { BiBucket.DAY -> "Weekly seasonal pattern"; BiBucket.WEEK -> "Annual weekly pattern"; BiBucket.MONTH -> "Annual seasonal pattern" }) { it[it.size - season] })
        fun clip(v: Double) = if (nonnegative) max(0.0, v) else v
        val evaluated = candidates.map { c -> Evaluated(c, (start until xs.size).map { i -> abs(clip(c.predict(xs.take(i))) - xs[i]) }) }
        val best = evaluated.minBy { it.mae }; val naive = evaluated.first().mae; val errors = best.errors.sorted(); val error = errors[ceil(errors.size * 0.9).toInt() - 1]
        val future = xs.toMutableList(); var date = data.last().date; val points = mutableListOf<BiForecastPoint>()
        for (i in 1..horizon) { date = bucket.next(date); val estimate = clip(best.candidate.predict(future)); if (!estimate.isFinite() || abs(estimate) > 1e15) return null; future += estimate; val spread = error * sqrt(i.toDouble()); points += BiForecastPoint(date, estimate, clip(estimate - spread), estimate + spread) }
        return BiForecastResult(best.candidate.name, xs.size, holdout, best.mae, naive, points)
    }
    private fun number(v: JsonElement?): Double? = (v as? JsonPrimitive)?.doubleOrNull?.takeIf { it.isFinite() }
    private fun timestamp(v: JsonElement?): Instant? = biString(v)?.let { runCatching { java.time.OffsetDateTime.parse(it).toInstant() }.getOrNull() }
    fun monthlyRanges(end: Instant, months: Int, now: Instant = Instant.now()): List<BiPeriod> {
        require(months == 36 || months == 48)
        val boundary = minOf(end, now).atZone(BiPeriod.zone).toLocalDate().withDayOfMonth(1)
        return (0 until months / 12).map { i -> val a = boundary.minusMonths((months - i * 12).toLong()); val b = a.plusMonths(12); BiPeriod(a.atStartOfDay(BiPeriod.zone).toInstant().toString(), b.atStartOfDay(BiPeriod.zone).toInstant().toString()) }
    }
    /** No invented zeros: every complete bucket needs an observed value and full observation coverage. */
    fun history(chunks: List<JsonElement>, metric: String, now: Instant = Instant.now()): BiHistory? {
        if (chunks.isEmpty() || chunks.size > 4) return null
        val first = biObject(chunks.first()); val groupBy = biArray(first["group_by"]).mapNotNull(::biString)
        val bucket = BiBucket.entries.singleOrNull { it.key in groupBy } ?: return null
        val dimensions = groupBy.filter { it != bucket.key }; val definition = biObject(biObject(first["metric_definitions"])[metric]); if (biString(definition["reduce"]) != "sum") return null
        val start = timestamp(first["from"]) ?: return null; var prior: Instant? = null
        val rows = mutableListOf<JsonObject>(); val seen = mutableSetOf<List<String?>>()
        chunks.forEach { chunk ->
            val r = biObject(chunk); val parsed = BiDisplayResult.parse(r) ?: return null
            val from = timestamp(r["from"]) ?: return null; val to = timestamp(r["to"]) ?: return null
            if (to <= from || ChronoUnit.DAYS.between(from, to) > 366 || (prior != null && prior != from) || r["dataset"] != first["dataset"] || r["source"] != first["source"] || r["group_by"] != first["group_by"] || r["filters"] != first["filters"] || biObject(r["metric_definitions"])[metric] != definition || biBool(r["snapshot"]) || biBool(r["comparison"]) || biBool(r["combined"]) || parsed.offset != 0 || parsed.rows.size != parsed.total || biArray(r["having"]).isNotEmpty() || biArray(r["filters"]).any { biString(biObject(it)["field"]) in listOf("day", "week", "month") }) return null
            parsed.rows.forEach { row -> val g = biObject(row["group"]); val key = groupBy.map { biString(g[it]) }; if (!seen.add(key)) return null; rows += row }
            prior = to
        }
        val end = minOf(prior ?: return null, now.atZone(BiPeriod.zone).toLocalDate().atStartOfDay(BiPeriod.zone).toInstant()); var cursor = start.atZone(BiPeriod.zone).toLocalDate()
        while (!bucket.aligned(cursor)) cursor = cursor.plusDays(1)
        if (cursor.atStartOfDay(BiPeriod.zone).toInstant() < start) cursor = bucket.next(cursor)
        val expected = mutableListOf<LocalDate>(); while (bucket.next(cursor).atStartOfDay(BiPeriod.zone).toInstant() <= end && expected.size <= 100) { expected += cursor; cursor = bucket.next(cursor) }
        if (expected.size !in 14..100) return null
        val dateSet = expected.toSet(); val groups = linkedMapOf<List<String?>, MutableList<BiHistoryPoint>>()
        rows.forEach { row ->
            val g = biObject(row["group"]); val date = biString(g[bucket.key])?.let { runCatching { LocalDate.parse(it) }.getOrNull() } ?: return@forEach
            if (date !in dateSet) return@forEach
            val key = dimensions.map { biString(g[it]) }; val points = groups.getOrPut(key) { mutableListOf() }
            val observed = number(biObject(row["observations"])[metric]); val sourceRows = number(row["source_rows"]); val v = number(biObject(row["values"])[metric]); if (sourceRows != null && sourceRows > 0 && observed == sourceRows && v != null) points += BiHistoryPoint(date, v)
        }
        return BiHistory(bucket, groups.mapNotNull { (key, points) -> if (points.size == expected.size && points.map { it.date }.toSet() == dateSet) BiHistorySeries(key.joinToString(" · ") { it ?: "Unknown" }.ifBlank { "Overall" }, points.sortedBy { it.date }) else null })
    }
}

data class BiScenarioInput(val units: Double, val price: Double, val cost: Double, val fixedCost: Double, val discountPct: Double, val volumeChangePct: Double, val unitCostChangePct: Double, val available: Double, val incoming: Double, val purchase: Double, val purchaseUnitCost: Double)
data class BiScenarioCase(val units: Double, val price: Double, val cost: Double, val revenue: Double, val contribution: Double, val profit: Double, val breakEvenUnits: Double?)
data class BiScenarioResult(val baseline: BiScenarioCase, val scenario: BiScenarioCase, val profitChange: Double, val procurementOutlay: Double, val stockShortfall: Double, val stockRemaining: Double)
fun biScenario(x: BiScenarioInput): BiScenarioResult? {
    val values = listOf(x.units,x.price,x.cost,x.fixedCost,x.discountPct,x.volumeChangePct,x.unitCostChangePct,x.available,x.incoming,x.purchase,x.purchaseUnitCost)
    if (values.any { !it.isFinite() || abs(it) > 1e12 } || listOf(x.units,x.price,x.cost,x.fixedCost,x.available,x.incoming,x.purchase,x.purchaseUnitCost).any { it < 0 } || x.discountPct !in 0.0..100.0 || x.volumeChangePct !in -100.0..10000.0 || x.unitCostChangePct !in -100.0..10000.0) return null
    fun calc(units: Double, price: Double, cost: Double): BiScenarioCase { val revenue = units * price; val contribution = units * (price - cost); return BiScenarioCase(units,price,cost,revenue,contribution,contribution-x.fixedCost,if(price>cost) ceil(x.fixedCost/(price-cost)) else null) }
    val baseline = calc(x.units,x.price,x.cost); val scenario = calc(x.units*(1+x.volumeChangePct/100),x.price*(1-x.discountPct/100),x.cost*(1+x.unitCostChangePct/100)); val supply=x.available+x.incoming+x.purchase
    return BiScenarioResult(baseline,scenario,scenario.profit-baseline.profit,x.purchase*x.purchaseUnitCost,max(0.0,scenario.units-supply),max(0.0,supply-scenario.units))
}
