package co.zw.nissangtr.management.rpc

import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import kotlinx.serialization.json.*

/** Server scope names and the same visibility rules as the staff web specialist selector. */
enum class BiSkill(val id: String, val title: String, val roles: Set<String>, val modules: Set<String>, val sections: List<String>) {
    BUSINESS("business", "Business intelligence", setOf("finance"), setOf("analytics"), listOf("business_health", "growth_opportunities", "operating_risks", "management_priorities")),
    MARKETING("marketing", "Marketing & CRM", setOf("finance", "sales"), setOf("crm"), listOf("customer_mix", "retention_opportunities", "campaign_ideas", "campaign_measurement")),
    FINANCE("finance", "Finance", setOf("finance"), setOf("finance"), listOf("profit_explanation", "expense_control", "cash_collection", "finance_actions")),
    HR("hr", "Human resources", setOf("hr"), setOf("hr"), listOf("workforce_overview", "attendance_patterns", "staffing_review", "team_actions")),
    SALES("sales", "Sales", setOf("finance", "sales"), setOf("analytics", "finance"), listOf("sales_movement", "order_value", "selling_opportunities", "sales_actions")),
    ITEMS("items", "Item performance", setOf("finance", "sales"), setOf("analytics", "finance"), listOf("best_sellers", "product_mix", "range_opportunities", "item_actions")),
    STOCK("stock", "Stock management", setOf("finance", "sales", "warehouse"), setOf("warehouse"), listOf("availability", "reorder_review", "quarantine_review", "stock_actions")),
    PROCUREMENT("procurement", "Procurement", setOf("finance", "warehouse"), setOf("procurement"), listOf("order_pipeline", "quotation_review", "supplier_coverage", "buying_actions")),
    LOGISTICS("logistics", "Logistics", setOf("warehouse", "sales", "dispatcher"), setOf("logistics"), listOf("delivery_progress", "delivery_exceptions", "dispatch_priorities", "delivery_actions")),
    FLEET("fleet", "Fleet", setOf("warehouse", "dispatcher"), setOf("fleet"), listOf("fleet_availability", "vehicle_status", "inspection_priorities", "fleet_actions")),
    WAREHOUSE("warehouse", "Warehouse planning", setOf("warehouse", "finance"), setOf("warehouse"), emptyList());

    companion object {
        fun visible(roles: Collection<String>, access: Collection<String>): List<BiSkill> {
            val recognized = ManagementHomeRoles.normalize(roles)
            return entries.filter { skill -> "admin" in recognized || (skill.roles.any { it in recognized } && (access.isEmpty() || skill.modules.any { module -> access.any { it.equals(module, true) } })) }
        }
    }
}

data class BiPeriod(val from: String, val to: String) {
    companion object {
        val zone: ZoneId = ZoneId.of("Africa/Harare")
        fun inclusive(start: String, end: String): BiPeriod {
            val a = LocalDate.parse(start); val b = LocalDate.parse(end)
            require(!b.isBefore(a) && ChronoUnit.DAYS.between(a, b) < 366) { "Choose up to 366 inclusive calendar days." }
            return BiPeriod(a.atStartOfDay(zone).toInstant().toString(), b.plusDays(1).atStartOfDay(zone).toInstant().toString())
        }
    }
    fun args(skill: BiSkill, warehouse: String? = null): JsonObject = buildJsonObject {
        require(skill != BiSkill.WAREHOUSE || !warehouse.isNullOrBlank()) { "Select a warehouse." }
        put("p_scope", skill.id); put("p_from", from); put("p_to", to)
        warehouse?.let { put("p_warehouse_id", it) }
    }
}

/** No arbitrary RPC names accepted by the native BI client. Backend authorization still applies. */
enum class BiOperation(val rpcName: String) {
    CATALOG("get_staff_bi_catalog"), QUERY("query_staff_bi"), COMPARE("compare_staff_bi"),
    LIST_WORKSPACE("list_staff_bi_workspace"), SAVE_WORKSPACE("save_staff_bi_workspace"), GET_WORKSPACE("get_staff_bi_workspace"), DELETE_WORKSPACE("delete_staff_bi_workspace"),
    LIST_MONITORS("list_staff_bi_monitors"), CREATE_MONITOR("create_staff_bi_monitor"), GET_MONITOR_RUN("get_staff_bi_monitor_run"), SET_MONITOR_ENABLED("set_staff_bi_monitor_enabled"), DELETE_MONITOR("delete_staff_bi_monitor"), SET_MONITOR_SMS("set_staff_bi_monitor_sms"),
}

fun biObject(v: JsonElement?): JsonObject = v as? JsonObject ?: JsonObject(emptyMap())
fun biArray(v: JsonElement?): List<JsonElement> = v as? JsonArray ?: emptyList()
fun biString(v: JsonElement?): String? = (v as? JsonPrimitive)?.contentOrNull
fun biTitle(s: String): String = s.replace('_', ' ').replaceFirstChar { it.uppercase() }
fun biValue(v: JsonElement?): String = biString(v)?.takeIf { it.isNotBlank() } ?: "Not available"
fun biBool(v: JsonElement?): Boolean = (v as? JsonPrimitive)?.booleanOrNull == true
fun biText(v: JsonElement?, max: Int = 700): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() && it.length <= max && it.none { ch -> ch in "{}<>`" } }
fun biTexts(v: JsonElement?, max: Int = 700): List<String> = biArray(v).take(4).mapNotNull { biText(it, max) }
fun biParams(vararg pairs: Pair<String, JsonElement>): JsonObject = JsonObject(mapOf(*pairs))

/** Only validated, bounded query results are rendered, never raw JSON. */
data class BiDisplayResult(val title: String, val source: String, val groups: List<String>, val metrics: List<String>, val definitions: JsonObject, val rows: List<JsonObject>, val total: Int, val offset: Int, val limit: Int, val comparison: Boolean, val note: String?) {
    companion object {
        fun parse(value: JsonElement?): BiDisplayResult? {
            val r = biObject(value)
            if (biString(r["version"]) != "bi-v1") return null
            val rows = r["rows"] as? JsonArray ?: return null
            val groups = biArray(r["group_by"]).mapNotNull(::biString)
            val metrics = biArray(r["metrics"]).mapNotNull(::biString)
            val total = biString(r["total_groups"])?.toIntOrNull() ?: return null
            val offset = biString(r["offset"])?.toIntOrNull() ?: 0
            val limit = biString(r["limit"])?.toIntOrNull() ?: 100
            if (groups.size > 4 || metrics.isEmpty() || metrics.size > 6 || rows.size > 100 || total < rows.size || offset < 0 || limit !in 1..100 || rows.any { it !is JsonObject }) return null
            return BiDisplayResult(biString(r["label"]) ?: "Analysis", biString(r["source"]) ?: "Authorized records", groups, metrics, biObject(r["metric_definitions"]), rows.map(::biObject), total, offset, limit, biBool(r["comparison"]), biString(r["note"]))
        }
    }
}
