package co.zw.nissangtr.management.rpc

import kotlinx.serialization.json.*

/** Matches the warehouse planning evidence contract, not AI-generated field names. */
data class WarehousePlanningSection(val key: String, val title: String, val note: String, val columns: List<Pair<String, String>>) {
    fun displayRows(planning: JsonObject): List<JsonObject> = biArray(planning[key]).mapNotNull { it as? JsonObject }.take(25)
}

object BiWarehousePlanning {
    private val part = "oem" to "Part number"
    private val stock = "on_hand" to "In stock"
    private val recent = "sold_30d" to "Last 30 days"
    private val previous = "sold_previous_30d" to "Previous 30 days"
    private val change = "trend_pct" to "Demand change (%)"
    val sections = listOf(
        WarehousePlanningSection("demand_growth", "Demand is increasing", "Review coverage and supplier capacity. A 25% rise or new demand after a zero-sales period is a review signal, not a confirmed forecast.", listOf(part, previous, recent, change, stock, "cover_days" to "Cover (days)")),
        WarehousePlanningSection("demand_decline", "Demand is slowing", "Review buying frequency and stock age. Check stockout periods and recent arrivals before reducing purchases.", listOf(part, previous, recent, change, stock)),
        WarehousePlanningSection("seasonal_watch", "Prepare for seasonal changes", "Compare the upcoming calendar month with matching months in both prior years. A seasonal signal is not a guaranteed forecast.", listOf(part, "target_month" to "Upcoming month", "same_month_last_year" to "Last year", "same_month_two_years_ago" to "Two years ago", "seasonal_index" to "Season vs normal (×)", stock)),
        WarehousePlanningSection("stocking_patterns", "Choose the right stocking strategy", "Use the observed annual selling frequency, demand pattern and part criticality to review the stocking policy.", listOf(part, stock, "selling_months12" to "Selling months out of 12", "demand_pattern" to "Demand pattern")),
        WarehousePlanningSection("coverage_risk", "Stock coverage and buying priorities", "Review quantities require sufficient history and measured lead time, current report dates and no unresolved incoming order. Confirm supplier, order units and price before saving a purchase.", listOf(part, stock, recent, "sold_90d" to "90-day sales", "cover_days" to "Cover (days)", "lead_days" to "Lead time (days)", "approved_incoming" to "Approved incoming", "pending_approval" to "Awaiting approval", "review_qty" to "Calculated review quantity")),
        WarehousePlanningSection("purchase_pipeline", "Check incoming orders before purchasing", "Approved and submitted orders are separate. Unconverted units and missing due dates require investigation.", listOf(part, "approved_incoming" to "Approved outstanding", "pending_approval" to "Awaiting approval", "overdue_incoming" to "Overdue units", "next_due" to "Next expected date", "unknown_uom_lines" to "Unknown unit conversions", "undated_lines" to "Missing due dates")),
        WarehousePlanningSection("aged_stock", "Stock age and excess inventory", "Stock received more than 180 days ago warrants review; batch history may be incomplete. Confirm margin, demand and condition before discounting.", listOf(part, stock, "aged_units" to "Units over 180 days", "oldest_batch" to "Oldest receipt", "sold_90d" to "90-day sales"))
    )
    fun value(row: JsonObject, field: String): String = when {
        field == "trend_pct" && biEvidenceNumber(row[field]) == null && biString(row["trend"]) == "new_demand" -> "New demand"
        field == "review_qty" && biEvidenceNumber(row[field]) == null -> "Check first"
        field == "demand_pattern" -> biString(row[field])?.let(::biTitle) ?: "Not available"
        else -> biValue(row[field])
    }
    fun stockingAdvice(row: JsonObject): String = when (biString(row["demand_pattern"])) {
        "regular" -> "Maintain planned stock cover and replenish routinely."
        "intermittent" -> "Consider smaller buffers or order on demand; retain critical parts."
        "no_recorded_sales" -> "Review stock age, fitment demand and whether the item is essential."
        null -> "Insufficient evidence for a stocking recommendation."
        else -> "Review more frequently and buy in smaller batches where economical."
    }
}
