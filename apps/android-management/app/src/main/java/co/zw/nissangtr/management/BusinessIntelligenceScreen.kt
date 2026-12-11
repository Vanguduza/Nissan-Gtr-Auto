package co.zw.nissangtr.management

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import co.zw.nissangtr.management.rpc.*
import co.zw.nissangtr.ui.shop.ShopStaffPanel
import co.zw.nissangtr.ui.shop.ShopStaffScreen
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import java.time.LocalDate

@Composable
private fun <T> BiSelect(label: String, values: List<T>, selected: T?, enabled: Boolean = true, title: (T) -> String, choose: (T) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Column {
        Text(label, style = MaterialTheme.typography.labelMedium)
        Box {
            OutlinedButton(onClick = { open = true }, enabled = enabled && values.isNotEmpty(), modifier = Modifier.fillMaxWidth()) { Text(selected?.let(title) ?: "Select $label") }
            DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                values.forEach { value -> DropdownMenuItem(text = { Text(title(value)) }, onClick = { open = false; choose(value) }) }
            }
        }
    }
}

@Composable
private fun BiLabelValue(label: String, value: String) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(label, Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        Text(value, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
    }
}

@Composable
private fun BiResultCard(raw: JsonElement?, onDrill: ((JsonObject) -> Unit)? = null) {
    val result = BiDisplayResult.parse(raw)
    if (result == null) { Text("A valid analytical result was not returned."); return }
    val metadata = biObject(raw)
    val combined = biBool(metadata["combined"])
    var chartMetric by remember(raw) { mutableStateOf(result.metrics.first()) }
    var showDetails by remember(raw) { mutableStateOf(false) }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var pendingCsv by remember { mutableStateOf<String?>(null) }
    var exportMessage by remember { mutableStateOf<String?>(null) }
    val export = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/csv")) { uri ->
        val csv = pendingCsv; pendingCsv = null
        if (uri != null && csv != null) {
            scope.launch {
                try {
                    withContext(Dispatchers.IO) { context.contentResolver.openOutputStream(uri, "wt")?.use { it.write(csv.toByteArray(Charsets.UTF_8)) } ?: error("Cannot write document") }
                    exportMessage = "Displayed results exported."
                } catch (e: CancellationException) { throw e } catch (_: Exception) { exportMessage = "Export failed. Check the selected document location." }
            }
        }
    }
    fun metricLabel(metric: String) = biString(biObject(result.definitions[metric])["label"]) ?: biTitle(metric)
    ShopStaffPanel(title = result.title) {
        Text("Source: ${result.source}", style = MaterialTheme.typography.bodySmall)
        Text(if (biBool(metadata["snapshot"])) "Current snapshot as of ${biEvidenceDate(metadata["as_of"])} (Harare)." else "Period: ${biEvidenceDate(metadata["from"])} – ${biEvidenceDate(metadata["to"], true)} (Harare).", style = MaterialTheme.typography.bodySmall)
        if (result.comparison) Text("Previous period: ${biEvidenceDate(metadata["previous_from"])} – ${biEvidenceDate(metadata["previous_to"], true)}.", style = MaterialTheme.typography.bodySmall)
        result.note?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
        biString(metadata["ranking_note"])?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
        Text("${result.total} result groups · ${if (result.rows.isEmpty()) "none displayed" else "${result.offset + 1}–${result.offset + result.rows.size} displayed"}")
        if (result.rows.isEmpty()) Text("No matching recorded observations. This is not an inferred zero.")
        else {
            BiSelect("Chart measure", result.metrics, chartMetric, title = ::metricLabel) { chartMetric = it }
            val definition = biObject(result.definitions[chartMetric])
            Text("Up to 12 observed values per comparable unit group; missing values are omitted.", style = MaterialTheme.typography.bodySmall)
            biEvidenceBars(result, chartMetric).forEach { part ->
                Text(part.title, style = MaterialTheme.typography.titleSmall)
                val peak = maxOf(1.0, part.bars.maxOf { kotlin.math.abs(it.value) })
                part.bars.forEach { bar ->
                    BiLabelValue(bar.title, biEvidenceValue(JsonPrimitive(bar.value), definition, bar.group))
                    LinearProgressIndicator(progress = (kotlin.math.abs(bar.value) / peak).toFloat(), modifier = Modifier.fillMaxWidth(), color = if (bar.value < 0) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
                }
            }
        }
        result.rows.forEach { row ->
            val group = biObject(row["group"]); val values = biObject(row["values"]); val previous = biObject(row["previous_values"])
            HorizontalDivider()
            if (result.groups.isNotEmpty()) Text(result.groups.joinToString(" · ") { "${biTitle(it)}: ${biValue(group[it])}" }, style = MaterialTheme.typography.titleSmall)
            result.metrics.forEach { metric ->
                val definition = biObject(result.definitions[metric]); val label = metricLabel(metric)
                BiLabelValue(label, biEvidenceValue(values[metric], definition, group))
                if (result.comparison) {
                    BiLabelValue("Previous $label", biEvidenceValue(previous[metric], definition, group))
                    val a = biEvidenceNumber(values[metric]); val b = biEvidenceNumber(previous[metric]); val delta = if (a != null && b != null) a-b else null
                    BiLabelValue("Difference", biEvidenceValue(delta?.let { JsonPrimitive(it) }, definition, group))
                    val change = if (delta != null && b != null && b > 0) delta/b*100 else null
                    BiLabelValue("Change (%)", biEvidenceNumberText(change).let { if (change?.isFinite() == true) "$it%" else it })
                }
                if (biString(definition["reduce"]) in listOf("avg", "min", "max")) BiLabelValue("Observations", biValue(biObject(row["observations"])[metric]))
            }
            if (combined) { BiLabelValue("Left source rows", biValue(row["left_source_rows"])); BiLabelValue("Right source rows", biValue(row["right_source_rows"])) }
            else BiLabelValue("Source rows", biValue(row["source_rows"]))
            if (result.comparison) BiLabelValue("Previous source rows", biValue(row["previous_source_rows"]))
            if(onDrill!=null && group.isNotEmpty()) OutlinedButton(onClick={onDrill(group)}){Text("Refine group")}
        }
        if (result.rows.isNotEmpty()) OutlinedButton(onClick = {
            pendingCsv = biEvidenceCsv(raw)
            if (pendingCsv != null) export.launch("bi-${(biString(metadata["dataset"]) ?: "result").filter { it.isLetterOrDigit() || it == '_' || it == '-' }.take(64)}.csv")
        }, enabled = pendingCsv == null) { Text("Export displayed CSV") }
        exportMessage?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
        OutlinedButton(onClick = { showDetails = !showDetails }) { Text(if (showDetails) "Hide evidence definitions" else "Query definitions and evidence") }
        if (showDetails) {
            BiLabelValue("Grouping", result.groups.joinToString(", ", transform = ::biTitle).ifBlank { "Overall" })
            val required = biArray(metadata["required_group_by"]).mapNotNull(::biString)
            if (required.isNotEmpty()) BiLabelValue("Required unit groups", required.joinToString(", ", transform = ::biTitle))
            fun criteria(value: JsonElement?, field: String) = biArray(value).map { v -> val f = biObject(v); "${biValue(f[field])} ${biValue(f["op"])} ${biValue(f["value"])}" }.joinToString("; ").ifBlank { "None" }
            BiLabelValue("Filters", criteria(metadata["filters"], "field")); BiLabelValue("Aggregate filters", criteria(metadata["having"], "metric"))
            if (combined) {
                listOf("left_query", "right_query").forEach { key -> val q = biObject(metadata[key]); BiLabelValue(biTitle(key), biValue(q["dataset"])); BiLabelValue("Dimension filters", criteria(q["filters"], "field")); BiLabelValue("Thresholds", criteria(q["having"], "metric")) }
                BiLabelValue("Operation", biValue(metadata["operation"]))
            }
            BiLabelValue("Sort", "${biValue(metadata["sort"])} (${biValue(metadata["direction"])})")
            result.metrics.forEach { m -> val d = biObject(result.definitions[m]); BiLabelValue(metricLabel(m), "${biValue(d["unit"])} · ${biValue(d["reduce"])}") }
        }
    }
}

@Composable
private fun BiSpecialistReport(skill: BiSkill, raw: JsonObject) {
    if (skill == BiSkill.WAREHOUSE) {
        val k = biObject(raw["kpis"]); val inv = biObject(k["warehouse_inventory"]); val movement = biObject(k["movement"]); val planning = biObject(k["planning"])
        ShopStaffPanel(title = "Warehouse stock decisions") {
            BiLabelValue("Units on hand", biValue(inv["on_hand_qty"])); BiLabelValue("Low-stock items", biValue(inv["low_stock_count"])); BiLabelValue("Stocked items with no sales", biValue(movement["no_sales_count"]))
            Text("Stock is scoped to the selected warehouse. Gross sales evidence can be business-wide; check supplier lead time and incoming orders before buying.", style = MaterialTheme.typography.bodySmall)
        }
        listOf("fast_unit_movers" to "Fast-moving items", "no_sales_stock" to "Stocked items with no sales", "long_coverage_stock" to "Long coverage", "reorder_candidates" to "Reorder review").forEach { (key, title) ->
            BiWarehouseRows(title, movement[key], listOf("oem", "qty_sold", "on_hand", "indicative_cover_days", "reorder_point"))
        }
        ShopStaffPanel(title = "Demand and stocking strategy") {
            BiLabelValue("First recorded sale", biValue(planning["history_first_record"]))
            BiLabelValue("Items with 90-day history", biValue(planning["history_eligible_count"]))
            BiLabelValue("Items with seasonal evidence", biValue(planning["seasonal_eligible_count"]))
            BiLabelValue("Items with measured lead time", biValue(planning["lead_eligible_count"]))
            Text("Posted gross physical-item sales assigned to this warehouse. Stock and incoming orders are current snapshots. Missing history, returns and stockouts can affect interpretation.", style = MaterialTheme.typography.bodySmall)
            if (biEvidenceNumber(planning["history_eligible_count"]) == 0.0) Text("No reliable 90-day demand rates yet. Use existing stock records and confirmed orders rather than extrapolating a few sales.")
        }
        ShopStaffPanel(title = "Monthly demand history") {
            Text("Full calendar months only. Missing history is not zero.", style = MaterialTheme.typography.bodySmall)
            val months = biArray(planning["monthly_units"]).mapNotNull { it as? JsonObject }.takeLast(24)
            val peak = maxOf(1.0, months.mapNotNull { biEvidenceNumber(it["units"]) }.filter { it >= 0 }.maxOrNull() ?: 0.0)
            if (months.isEmpty()) Text("No monthly demand history was returned.")
            months.forEach { month ->
                val n = biEvidenceNumber(month["units"])
                BiLabelValue(biValue(month["month"]).take(7), if (n == null) "Not available" else "${biEvidenceNumberText(n)} units")
                if (n != null && n >= 0) LinearProgressIndicator(progress = (n/peak).toFloat(), modifier = Modifier.fillMaxWidth())
            }
        }
        BiWarehousePlanning.sections.forEach { section ->
            ShopStaffPanel(title = section.title) {
                Text(section.note, style = MaterialTheme.typography.bodySmall)
                if (section.key == "seasonal_watch" && biEvidenceNumber(planning["seasonal_eligible_count"]) == 0.0) Text("Insufficient history to identify recurring seasonal demand.")
                val evidence = section.displayRows(planning)
                if (evidence.isEmpty()) Text("No supported candidates were returned.")
                evidence.forEach { row ->
                    HorizontalDivider()
                    section.columns.forEach { (field, label) -> BiLabelValue(label, BiWarehousePlanning.value(row, field)) }
                    if (section.key == "stocking_patterns") Text(BiWarehousePlanning.stockingAdvice(row))
                }
            }
        }
        ShopStaffPanel(title = "Before making changes") {
            Text("Review the existing procurement or pricing workflow. Confirm part number, supplier, quantities, current margin and incoming orders. No purchasing or pricing change has been applied by this analysis.")
        }
        return
    }
    val report = biObject(raw["report"])
    skill.sections.forEach { field ->
        ShopStaffPanel(title = biTitle(field)) {
            val paragraphs = biTexts(report[field]); if (paragraphs.isEmpty()) Text("No readable finding was returned.") else paragraphs.forEach { Text(it) }
        }
    }
    val facts = biArray(biObject(raw["analysis"])["facts"])
    if (facts.isNotEmpty()) ShopStaffPanel(title = "Evidence sources and limitations") {
        facts.take(30).forEach { fact -> val f = biObject(fact); biText(f["title"], 180)?.let { Text(it, style = MaterialTheme.typography.titleSmall) }; biText(f["source"], 300)?.let { Text(it) }; biText(f["limit"], 700)?.let { Text(it, style = MaterialTheme.typography.bodySmall) } }
    }
}

@Composable
private fun BiWarehouseRows(title: String, raw: JsonElement?, columns: List<String>) {
    ShopStaffPanel(title = title) {
        val rows = biArray(raw).take(20)
        if (rows.isEmpty()) Text("No rows returned for this section.")
        rows.forEach { item ->
            val row = biObject(item); HorizontalDivider(); columns.filter { row.containsKey(it) }.forEach { BiLabelValue(biTitle(it), biValue(row[it])) }
        }
    }
}

@Composable
fun BusinessIntelligenceScreen(rpc: RpcClient, staffRoles: List<String>, moduleAccess: List<String>, onBack: () -> Unit) {
    val visible = BiSkill.visible(staffRoles, moduleAccess)
    var skill by remember(visible) { mutableStateOf(visible.firstOrNull()) }
    val today = LocalDate.now(BiPeriod.zone)
    var start by remember { mutableStateOf(today.minusDays(29).toString()) }
    var end by remember { mutableStateOf(today.toString()) }
    var warehouses by remember { mutableStateOf<List<WarehouseRef>>(emptyList()) }
    var warehouse by remember { mutableStateOf<WarehouseRef?>(null) }
    var warehouseError by remember { mutableStateOf(false) }
    LaunchedEffect(skill) {
        if (skill == BiSkill.WAREHOUSE) {
            warehouseError = false
            try { warehouses = rpc.listWarehouses(); warehouse = warehouses.firstOrNull() } catch (e: CancellationException) { throw e } catch (_: Exception) { warehouses = emptyList(); warehouse = null; warehouseError = true }
        } else { warehouse = null }
    }
    ShopStaffScreen(title = "Business intelligence", subtitle = "Live authorized staff evidence", onBack = onBack) {
        if (visible.isEmpty()) { Text("No specialist is available for your staff role."); return@ShopStaffScreen }
        Text("Choose a specialist. All results use the same permission-scoped business records as the web application.")
        BiSelect("Specialist", visible, skill, title = { it.title }) { skill = it }
        if (skill == BiSkill.WAREHOUSE) {
            BiSelect("Warehouse", warehouses, warehouse, title = { "${it.code} · ${it.name}" }) { warehouse = it }
            if (warehouseError) Text("Warehouse access unavailable.", color = MaterialTheme.colorScheme.error)
        }
        OutlinedTextField(value = start, onValueChange = { start = it }, label = { Text("From (YYYY-MM-DD)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(value = end, onValueChange = { end = it }, label = { Text("To (inclusive, YYYY-MM-DD)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        val selected = skill ?: return@ShopStaffScreen
        val period = remember(start, end) { runCatching { BiPeriod.inclusive(start, end) }.getOrNull() }
        if (period == null) { Text("Enter valid dates within a 366-day period."); return@ShopStaffScreen }
        if (selected == BiSkill.WAREHOUSE && warehouse == null) return@ShopStaffScreen
        val selectedWarehouse = if (selected == BiSkill.WAREHOUSE) warehouse?.id else null
        key(rpc.currentUserId(), selected, period, selectedWarehouse) {
            BiNativeSession(rpc, selected, period, selectedWarehouse, ManagementHomeRoles.normalize(staffRoles).contains("admin"))
        }
    }
}

@Composable
private fun BiNativeSession(rpc: RpcClient, skill: BiSkill, period: BiPeriod, warehouse: String?, admin: Boolean) {
    val scope = rememberCoroutineScope()
    var report by remember { mutableStateOf<JsonObject?>(null) }
    var question by remember { mutableStateOf("") }
    var turns by remember { mutableStateOf<List<Pair<String, JsonObject>>>(emptyList()) }
    var archiveId by remember { mutableStateOf<String?>(null) }
    var archiveName by remember { mutableStateOf("") }
    var archives by remember { mutableStateOf<List<JsonElement>>(emptyList()) }
    var historical by remember { mutableStateOf(false) }
    val archiveBase = remember(skill, period, warehouse) { JsonObject(period.args(skill, warehouse) + ("p_kind" to JsonPrimitive("conversation"))) }
    fun archivePayload(items: List<Pair<String, JsonObject>>) = biParams("turns" to JsonArray(items.map { (q, a) -> biParams("question" to JsonPrimitive(q), "answer" to a) }))
    suspend fun saveArchive(id: String?, items: List<Pair<String, JsonObject>>) {
        val args = JsonObject(archiveBase + mapOf("p_title" to JsonPrimitive(archiveName.trim()), "p_payload" to archivePayload(items)) + (id?.let { mapOf("p_id" to JsonPrimitive(it)) } ?: emptyMap()))
        archiveId = biString(rpc.biRpc(BiOperation.SAVE_WORKSPACE, args)) ?: error("Conversation save not confirmed.")
    }

    var busy by remember { mutableStateOf(false) }; var error by remember { mutableStateOf<String?>(null) }
    var showExplorer by remember { mutableStateOf(false) }
    fun perform(action: suspend () -> Unit) {
        if (busy) return
        busy = true; error = null
        scope.launch { try { action() } catch (e: CancellationException) { throw e } catch (_: Exception) { error = "Analysis unavailable. Check your staff access, connection and recorded evidence." } finally { busy = false } }
    }
    Button(onClick = { perform { report = rpc.biSpecialist(skill, period, warehouse) } }, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text(if (busy) "Working…" else "Run specialist analysis") }
    report?.let { BiSpecialistReport(skill, it) }
    ShopStaffPanel(title = "Ask this specialist") {
        Text("Ask about business evidence. Do not enter contact details, passwords or API keys.", style = MaterialTheme.typography.bodySmall)
        if (historical) Text("Saved historical conversation. Ask again to retrieve current evidence.", style = MaterialTheme.typography.bodySmall)
        turns.forEach { (q, answer) ->
            Text(q, style = MaterialTheme.typography.titleSmall)
            Text(biText(answer["answer"]) ?: "Readable answer unavailable.")
            biTexts(answer["next_steps"], 220).forEach { Text("Next step: $it") }
            biTexts(answer["missing_information"], 220).forEach { Text("Check: $it") }
            biArray(answer["sources"]).take(4).forEach { src -> val r = biObject(src); Text("${biValue(r["title"])}: ${biValue(r["source"])}", style = MaterialTheme.typography.bodySmall) }
            biArray(answer["analytics"]).take(3).forEach { BiResultCard(it) }
        }
        OutlinedTextField(value = question, onValueChange = { question = it.take(600) }, label = { Text("Your question") }, enabled = !busy, modifier = Modifier.fillMaxWidth())
        Button(onClick = { val q = question.trim(); perform { val response = rpc.biSpecialist(skill, period, warehouse, q, turns.map { it.first }); val answer = biObject(response["answer"]); check(biText(answer["answer"]) != null); turns = (turns + (q to answer)).takeLast(12); question = ""; archiveId?.let { id -> try { saveArchive(id, turns) } catch (e: CancellationException) { throw e } catch (_: Exception) { error = "Answer received, but archive update failed. Save the conversation manually." } } } }, enabled = !busy && question.isNotBlank()) { Text("Ask specialist") }
        if (turns.isNotEmpty()) OutlinedButton(onClick = { turns = emptyList(); archiveId = null; archiveName = ""; historical = false }, enabled = !busy) { Text("Clear conversation") }
    }
    ShopStaffPanel(title = "Private saved conversations") {
        OutlinedTextField(value = archiveName, onValueChange = { archiveName = it.take(100) }, label = { Text("Conversation name") }, enabled = !busy, modifier = Modifier.fillMaxWidth())
        OutlinedButton(onClick = { perform { saveArchive(null, turns) } }, enabled = !busy && turns.isNotEmpty() && archiveName.isNotBlank()) { Text("Save new conversation") }
        if (archiveId != null) OutlinedButton(onClick = { perform { saveArchive(archiveId, turns) } }, enabled = !busy && turns.isNotEmpty() && archiveName.isNotBlank()) { Text("Update saved conversation") }
        OutlinedButton(onClick = { perform { archives = biArray(rpc.biRpc(BiOperation.LIST_WORKSPACE, archiveBase)) } }, enabled = !busy) { Text("List saved conversations") }
        archives.take(100).forEach { raw ->
            val r = biObject(raw); val id = biString(r["id"]) ?: return@forEach; Text(biValue(r["title"]))
            OutlinedButton(onClick = { perform {
                val e = biObject(rpc.biRpc(BiOperation.GET_WORKSPACE, biParams("p_id" to JsonPrimitive(id))))
                check(biString(e["kind"]) == "conversation" && biString(e["scope"]) == skill.id && biString(e["warehouse_id"]) == warehouse)
                check(java.time.OffsetDateTime.parse(biString(e["period_from"])!!).toInstant() == java.time.Instant.parse(period.from) && java.time.OffsetDateTime.parse(biString(e["period_to"])!!).toInstant() == java.time.Instant.parse(period.to))
                turns = biArray(biObject(e["payload"])["turns"]).takeLast(12).mapNotNull { v -> val t = biObject(v); val q = biText(t["question"], 600); val a = biObject(t["answer"]); if (q != null && biText(a["answer"]) != null) q to a else null }
                archiveId = id; archiveName = biValue(e["title"]); historical = true
            } }, enabled = !busy) { Text("Load conversation") }
            OutlinedButton(onClick = { perform { check(biBool(rpc.biRpc(BiOperation.DELETE_WORKSPACE, biParams("p_id" to JsonPrimitive(id))))); archives = archives.filter { biString(biObject(it)["id"]) != id }; if (archiveId == id) archiveId = null } }, enabled = !busy) { Text("Delete saved conversation") }
        }
    }
    error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
    OutlinedButton(onClick = { showExplorer = !showExplorer }, modifier = Modifier.fillMaxWidth()) { Text(if (showExplorer) "Close data explorer" else "Open data explorer") }
    if (showExplorer) BiNativeExplorer(rpc, skill, period, warehouse, admin)
}

private data class BiFilterInput(val field:String,val op:String,val value:String)
private data class BiCalculationInput(val id:String,val op:String,val left:String,val right:String)
private data class BiThresholdInput(val metric:String,val op:String,val value:String)

@Composable
private fun BiNativeExplorer(rpc: RpcClient, skill: BiSkill, period: BiPeriod, warehouse: String?, admin: Boolean) {
    val scope = rememberCoroutineScope(); val base = remember(skill, period, warehouse) { period.args(skill, warehouse) }
    var datasets by remember { mutableStateOf(JsonObject(emptyMap())) }; var dataset by remember { mutableStateOf<String?>(null) }
    var metrics by remember { mutableStateOf<List<String>>(emptyList()) }; var groups by remember { mutableStateOf<List<String>>(emptyList()) }
    val filters = remember { mutableStateListOf<BiFilterInput>() }; val thresholds = remember { mutableStateListOf<BiThresholdInput>() }; val calculations = remember { mutableStateListOf<BiCalculationInput>() }; var sort by remember { mutableStateOf("group") }; var direction by remember { mutableStateOf("desc") }; var limit by remember { mutableStateOf(25) }
    var compare by remember { mutableStateOf(false) }; var result by remember { mutableStateOf<JsonElement?>(null) }; var lastQuery by remember { mutableStateOf<JsonObject?>(null) }
    var busy by remember { mutableStateOf(false) }; var message by remember { mutableStateOf<String?>(null) }; var saveName by remember { mutableStateOf("") }; var savedId by remember { mutableStateOf<String?>(null) }; var saved by remember { mutableStateOf<List<JsonElement>>(emptyList()) }
    fun perform(action: suspend () -> Unit) { if (busy) return; busy = true; message = null; scope.launch { try { action() } catch (e: CancellationException) { throw e } catch (_: Exception) { message = "Operation unavailable. Check access, query fields or connection." } finally { busy = false } } }
    fun chooseDataset(id: String) { dataset = id; metrics = biObject(biObject(datasets[id])["metrics"]).keys.take(1); groups = emptyList(); filters.clear(); thresholds.clear(); calculations.clear(); sort = "group"; direction = "desc"; compare = false; lastQuery = null; result = null; savedId = null }
    LaunchedEffect(Unit) { try { val r = biObject(rpc.biRpc(BiOperation.CATALOG, base)); datasets = biObject(r["datasets"]); datasets.keys.firstOrNull()?.let(::chooseDataset) } catch (e: CancellationException) { throw e } catch (_: Exception) { message = "Authorized catalogue unavailable." } }
    val meta = biObject(dataset?.let { datasets[it] }); val defs = biObject(meta["metrics"]); val dims = biArray(meta["dimensions"]).mapNotNull(::biString)
    val required = metrics.flatMap { biArray(biObject(defs[it])["requires"]).mapNotNull(::biString) }.distinct()
    val comparable = !biBool(meta["snapshot"]) && groups.none { it in listOf("day", "week", "month") }
    val outputMetrics = metrics + calculations.map { it.id }
    fun metricLabel(m: String) = biString(biObject(defs[m])["label"]) ?: if (m.startsWith("calc_")) "Calculation ${m.last()}" else biTitle(m)
    val valid = filters.all { it.field in dims && it.value.isNotBlank() } && calculations.all { it.left in metrics && it.right in metrics } && thresholds.all { it.metric in outputMetrics && it.value.toDoubleOrNull()?.isFinite() == true }
    suspend fun execute(q: JsonObject) { val raw = rpc.biRpc(BiOperation.QUERY, JsonObject(base + ("p_query" to q))); check(BiDisplayResult.parse(raw) != null); result = raw; lastQuery = q }
    fun query(): JsonObject = buildJsonObject {
        put("dataset", dataset ?: error("Dataset required")); put("metrics", JsonArray(metrics.map { JsonPrimitive(it) })); put("group_by", JsonArray(groups.map { JsonPrimitive(it) }))
        put("filters", JsonArray(filters.map { f -> buildJsonObject { put("field", f.field); put("op", f.op); put("value", f.value.trim()) } }))
        put("having", JsonArray(thresholds.map { h -> buildJsonObject { put("metric", h.metric); put("op", h.op); put("value", h.value.toDouble()) } }))
        put("calculate", JsonArray(calculations.map { f -> buildJsonObject { put("id", f.id); put("op", f.op); put("left", f.left); put("right", f.right) } }))
        put("compare", compare && comparable); put("limit", limit); put("offset", 0); put("sort", sort.takeIf { it in outputMetrics } ?: "group"); put("direction", direction)
    }
    ShopStaffPanel(title = "Custom analytical query") {
        BiSelect("Dataset", datasets.keys.toList(), dataset, !busy, { biString(biObject(datasets[it])["label"]) ?: biTitle(it) }, ::chooseDataset)
        Text("Measures (up to four)", style = MaterialTheme.typography.titleSmall)
        defs.keys.forEach { m -> Row { Checkbox(checked = m in metrics, enabled = !busy && (m in metrics || metrics.size < 4), onCheckedChange = { checked -> metrics = if (checked) metrics + m else metrics - m; if (!checked) { calculations.removeAll { it.left == m || it.right == m }; thresholds.removeAll { it.metric !in metrics && calculations.none { c -> c.id == it.metric } }; if (sort != "group" && sort !in metrics && calculations.none { it.id == sort }) sort = "group" } }); Text(biString(biObject(defs[m])["label"]) ?: biTitle(m), Modifier.padding(top = 12.dp)) } }
        Text("Breakdown fields", style = MaterialTheme.typography.titleSmall)
        dims.forEach { d -> Row { Checkbox(checked = d in groups || d in required, enabled = !busy && d !in required && (d in groups || (groups + required).distinct().size < 4), onCheckedChange = { checked -> groups = if (checked) groups + d else groups - d }); Text(biTitle(d) + if (d in required) " (required)" else "", Modifier.padding(top = 12.dp)) } }
        Text("Dimension filters", style = MaterialTheme.typography.titleSmall)
        filters.forEachIndexed { i, f ->
            BiSelect("Filter field ${i+1}", dims, f.field, !busy, ::biTitle) { filters[i] = f.copy(field=it) }
            BiSelect("Match", listOf("eq","neq","contains"), f.op, !busy, { mapOf("eq" to "Equals", "neq" to "Does not equal", "contains" to "Contains")[it] ?: it }) { filters[i] = f.copy(op=it) }
            OutlinedTextField(value=f.value,onValueChange={filters[i]=f.copy(value=it.take(120))},label={Text("Filter value")},enabled=!busy,modifier=Modifier.fillMaxWidth())
            OutlinedButton(onClick={filters.removeAt(i)},enabled=!busy){Text("Remove filter")}
        }
        OutlinedButton(onClick={filters.add(BiFilterInput(dims.first(),"eq",""))},enabled=!busy&&dims.isNotEmpty()&&filters.size<6){Text("Add dimension filter")}
        Text("Calculated measures",style=MaterialTheme.typography.titleSmall)
        calculations.forEachIndexed { i,f ->
            BiSelect("First measure",metrics,f.left,!busy,::metricLabel){calculations[i]=f.copy(left=it)}
            BiSelect("Calculation",listOf("ratio_pct","ratio","difference","sum"),f.op,!busy,{mapOf("ratio_pct" to "Percentage of","ratio" to "Divide by","difference" to "Subtract","sum" to "Add")[it]?:it}){calculations[i]=f.copy(op=it)}
            BiSelect("Second measure",metrics,f.right,!busy,::metricLabel){calculations[i]=f.copy(right=it)}
            OutlinedButton(onClick={calculations.removeAt(i);thresholds.removeAll{it.metric==f.id}},enabled=!busy){Text("Remove calculation")}
        }
        OutlinedButton(onClick={calculations.add(BiCalculationInput(if(calculations.any{it.id=="calc_1"})"calc_2" else "calc_1","ratio_pct",metrics[0],metrics[1]))},enabled=!busy&&metrics.size>=2&&calculations.size<2){Text("Add calculation")}
        Text("Result thresholds",style=MaterialTheme.typography.titleSmall)
        thresholds.forEachIndexed{i,h->
            BiSelect("Threshold measure",outputMetrics,h.metric,!busy,::metricLabel){thresholds[i]=h.copy(metric=it)}
            BiSelect("Condition",listOf("gte","gt","lt","lte","eq"),h.op,!busy,{mapOf("gte" to "At least","gt" to "Greater than","lt" to "Less than","lte" to "At most","eq" to "Equals")[it]?:it}){thresholds[i]=h.copy(op=it)}
            OutlinedTextField(value=h.value,onValueChange={thresholds[i]=h.copy(value=it.take(24))},label={Text("Threshold")},enabled=!busy,modifier=Modifier.fillMaxWidth())
            OutlinedButton(onClick={thresholds.removeAt(i)},enabled=!busy){Text("Remove threshold")}
        }
        OutlinedButton(onClick={thresholds.add(BiThresholdInput(outputMetrics.first(),"gte",""))},enabled=!busy&&outputMetrics.isNotEmpty()&&thresholds.size<4){Text("Add result threshold")}
        BiSelect("Sort by",listOf("group")+outputMetrics,sort,!busy,{if(it=="group")"Grouping fields" else metricLabel(it)}){sort=it}
        BiSelect("Sort direction",listOf("asc","desc"),direction,!busy,{if(it=="asc")"Ascending" else "Descending"}){direction=it}
        BiSelect("Rows per page",listOf(10,25,50,100),limit,!busy,{it.toString()}){limit=it}
        Row { Checkbox(checked = compare && comparable, enabled = !busy && comparable, onCheckedChange = { compare = it }); Text("Compare preceding period", Modifier.padding(top = 12.dp)) }
        Button(onClick = { perform { savedId = null; execute(query()) } }, enabled = !busy && dataset != null && metrics.isNotEmpty() && (groups + required).distinct().size <= 4 && valid) { Text("Run custom query") }
    }
    result?.let { raw ->
        BiResultCard(raw, onDrill = { group ->
            val entries=group.entries.filter{it.key in dims && biString(it.value)?.isNotBlank()==true}
            val next=filters.filter{f->entries.none{it.key==f.field}}+entries.map{BiFilterInput(it.key,"eq",biString(it.value)!!)}
            if(entries.isNotEmpty()&&next.size<=6){filters.clear();filters.addAll(next);groups=groups.filter{g->entries.none{it.key==g}};result=null;lastQuery=null;savedId=null;message="Group selected. Choose another breakdown and rerun."}else message="No additional permitted filters available."
        })
        val parsed = BiDisplayResult.parse(raw)
        if (parsed != null && lastQuery != null) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                OutlinedButton(onClick = { perform { execute(JsonObject(lastQuery!! + ("offset" to JsonPrimitive((parsed.offset - parsed.limit).coerceAtLeast(0))))) } }, enabled = !busy && parsed.offset > 0) { Text("Previous") }
                OutlinedButton(onClick = { perform { execute(JsonObject(lastQuery!! + ("offset" to JsonPrimitive(parsed.offset + parsed.limit)))) } }, enabled = !busy && parsed.offset + parsed.limit < parsed.total && parsed.offset + parsed.limit <= 10000) { Text("Next") }
            }
        }
    }
    if (result != null && lastQuery != null) key(lastQuery) { BiNativeForecast(rpc, skill, period, warehouse, lastQuery!!, result!!); BiNativeCompare(rpc, skill, period, warehouse, datasets, lastQuery!!, result!!) }
    if (skill in setOf(BiSkill.BUSINESS, BiSkill.FINANCE, BiSkill.SALES, BiSkill.ITEMS, BiSkill.STOCK, BiSkill.WAREHOUSE, BiSkill.PROCUREMENT)) BiNativeScenario()
    ShopStaffPanel(title = "Private saved analyses") {
        OutlinedTextField(value = saveName, onValueChange = { saveName = it.take(100) }, label = { Text("Analysis name") }, enabled = !busy, modifier = Modifier.fillMaxWidth())
        Button(onClick = { perform { val q = lastQuery ?: error("Run query first"); val args = JsonObject(base + mapOf("p_kind" to JsonPrimitive("query"), "p_title" to JsonPrimitive(saveName.trim()), "p_payload" to biParams("query" to JsonObject(q + ("offset" to JsonPrimitive(0)))))); savedId = biString(rpc.biRpc(BiOperation.SAVE_WORKSPACE, args)) ?: error("Save not confirmed"); message = "Private analysis saved." } }, enabled = !busy && lastQuery != null && saveName.isNotBlank()) { Text("Save analysis") }
        OutlinedButton(onClick = { perform { saved = biArray(rpc.biRpc(BiOperation.LIST_WORKSPACE, JsonObject(base + ("p_kind" to JsonPrimitive("query"))))) } }, enabled = !busy) { Text("List saved analyses") }
        saved.take(100).forEach { raw -> val e = biObject(raw); val id = biString(e["id"]) ?: return@forEach; val title = biValue(e["title"])
            Text(title)
            OutlinedButton(onClick = { perform { val entry = biObject(rpc.biRpc(BiOperation.GET_WORKSPACE, biParams("p_id" to JsonPrimitive(id)))); val q = biObject(biObject(entry["payload"])["query"]); val same = biString(entry["scope"]) == skill.id && biString(entry["warehouse_id"]) == warehouse; check(same); execute(JsonObject(q + ("offset" to JsonPrimitive(0)))); savedId = id; saveName = title; message = "Saved definition rerun for the selected period." } }, enabled = !busy) { Text("Run $title") }
            OutlinedButton(onClick = { perform { check(biBool(rpc.biRpc(BiOperation.DELETE_WORKSPACE, biParams("p_id" to JsonPrimitive(id))))); saved = saved.filter { biString(biObject(it)["id"]) != id }; if (savedId == id) savedId = null } }, enabled = !busy) { Text("Delete saved analysis") }
        }
    }
    if (admin) BiNativeMonitor(rpc, skill, warehouse, savedId, result)
    message?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
}

@Composable
private fun BiNativeMonitor(rpc: RpcClient, skill: BiSkill, warehouse: String?, savedId: String?, queryResult: JsonElement?) {
    val scope = rememberCoroutineScope(); var rules by remember { mutableStateOf<List<JsonElement>>(emptyList()) }; var cadence by remember { mutableStateOf("daily") }; var days by remember { mutableStateOf("30") }; var busy by remember { mutableStateOf(false) }; var message by remember { mutableStateOf<String?>(null) }; var result by remember { mutableStateOf<JsonElement?>(null) }
    val current=biObject(queryResult); val changeMetrics=if(biBool(current["comparison"])&&biArray(current["having"]).isEmpty())biArray(current["metrics"]).mapNotNull(::biString) else emptyList(); var changeMetric by remember(savedId){mutableStateOf("none")}; var changePct by remember(savedId){mutableStateOf("25")}
    val args = buildJsonObject { put("p_scope", skill.id); warehouse?.let { put("p_warehouse_id", it) } }
    suspend fun refresh() { rules = biArray(rpc.biRpc(BiOperation.LIST_MONITORS, args)) }
    fun perform(action: suspend () -> Unit) { if (busy) return; busy = true; message = null; scope.launch { try { action() } catch (e: CancellationException) { throw e } catch (_: Exception) { message = "Schedule operation unavailable." } finally { busy = false } } }
    ShopStaffPanel(title = "Scheduled intelligence") {
        Text("Administrator-owned schedules use completed Harare calendar days. Save an analysis before creating a schedule.", style = MaterialTheme.typography.bodySmall)
        BiSelect("Cadence", listOf("daily", "weekly", "monthly"), cadence, !busy, ::biTitle) { cadence = it }
        OutlinedTextField(value = days, onValueChange = { days = it.take(3) }, label = { Text("Completed days") }, enabled = !busy, modifier = Modifier.fillMaxWidth())
        if(changeMetrics.isNotEmpty()){
            BiSelect("Percentage-change alert",listOf("none")+changeMetrics,changeMetric,!busy,{if(it=="none")"None" else biTitle(it)}){changeMetric=it}
            if(changeMetric in changeMetrics) OutlinedTextField(value=changePct,onValueChange={changePct=it.take(24)},label={Text("Absolute percentage change")},enabled=!busy,modifier=Modifier.fillMaxWidth())
        }
        Button(onClick = { perform { check(biString(rpc.biRpc(BiOperation.CREATE_MONITOR, buildJsonObject { put("p_saved_id", savedId!!); put("p_cadence", cadence); put("p_days", days.toInt()); if(changeMetric in changeMetrics){put("p_change_metric",changeMetric);put("p_change_pct",changePct.toDouble())} })) != null); refresh() } }, enabled = !busy && savedId != null && (days.toIntOrNull() ?: 0) in 1..366 && (changeMetric !in changeMetrics || (changePct.toDoubleOrNull()?.let{it>0&&it<=10000}==true))) { Text("Create schedule") }
        OutlinedButton(onClick = { perform { refresh() } }, enabled = !busy) { Text("List schedules") }
        rules.take(20).forEach { raw -> val r = biObject(raw); val id = biString(r["id"]) ?: return@forEach; val latest = biObject(r["latest"]); HorizontalDivider(); Text(biValue(r["title"]), style = MaterialTheme.typography.titleSmall); Text("${biValue(r["cadence"])} · ${if (biBool(r["enabled"])) "Enabled" else "Paused"} · ${biValue(latest["status"])}")
            OutlinedButton(onClick = { perform { check(biBool(rpc.biRpc(BiOperation.SET_MONITOR_ENABLED, biParams("p_id" to JsonPrimitive(id), "p_enabled" to JsonPrimitive(!biBool(r["enabled"])))))); refresh() } }, enabled = !busy) { Text(if (biBool(r["enabled"])) "Pause" else "Resume") }
            if (biBool(r["is_exception_monitor"])) {
                val enabled = biBool(r["notify_sms"]); val ready = biBool(r["sms_recipient_ready"]); Text("Exception SMS: ${if (enabled && ready) "On" else if (enabled) "Recipient changed — suppressed" else "Off"}")
                OutlinedButton(onClick = { perform { check(biBool(rpc.biRpc(BiOperation.SET_MONITOR_SMS, biParams("p_id" to JsonPrimitive(id), "p_enabled" to JsonPrimitive(!enabled))))); refresh() } }, enabled = !busy && (enabled || biBool(r["sms_phone_verified"]))) { Text(if (enabled) "Disable exception SMS" else "Enable exception SMS") }
            }
            biString(latest["id"])?.let { run -> OutlinedButton(onClick = { perform { val v = biObject(rpc.biRpc(BiOperation.GET_MONITOR_RUN, biParams("p_run_id" to JsonPrimitive(run)))); result = v["result"] } }, enabled = !busy) { Text("Open latest result") } }
            OutlinedButton(onClick = { perform { check(biBool(rpc.biRpc(BiOperation.DELETE_MONITOR, biParams("p_id" to JsonPrimitive(id))))); result = null; refresh() } }, enabled = !busy) { Text("Delete schedule") }
        }
        result?.let { BiResultCard(it) }; message?.let { Text(it) }
    }
}


private fun biNumber(n: Double?) = if (n == null || !n.isFinite()) "Not available" else java.text.NumberFormat.getNumberInstance(java.util.Locale.US).apply { maximumFractionDigits = 2 }.format(n)

@Composable
private fun BiNativeForecast(rpc: RpcClient, skill: BiSkill, period: BiPeriod, warehouse: String?, query: JsonObject, raw: JsonElement) {
    val r = biObject(raw); val defs = biObject(r["metric_definitions"]); val groups = biArray(r["group_by"]).mapNotNull(::biString)
    val choices = biArray(r["metrics"]).mapNotNull(::biString).filter { biString(biObject(defs[it])["reduce"]) == "sum" }
    if (choices.isEmpty() || BiBucket.entries.count { it.key in groups } != 1 || biBool(r["snapshot"]) || biBool(r["comparison"]) || biBool(r["combined"]) || biArray(r["having"]).isNotEmpty() || biArray(r["filters"]).any { biString(biObject(it)["field"]) in listOf("day", "week", "month") }) return
    var open by remember { mutableStateOf(false) }; var metric by remember { mutableStateOf(choices.first()) }; var months by remember { mutableStateOf(36) }; var horizon by remember { mutableStateOf(6) }; var group by remember { mutableStateOf(0) }; var extended by remember { mutableStateOf<List<JsonElement>?>(null) }; var busy by remember { mutableStateOf(false) }; var error by remember { mutableStateOf<String?>(null) }; val scope = rememberCoroutineScope()
    ShopStaffPanel(title = "Forecast from recorded history") {
        OutlinedButton(onClick = { open = !open }, enabled = !busy) { Text(if (open) "Close forecast" else "Open forecast") }
        if (open) {
            BiSelect("Measure", choices, metric, !busy, { biString(biObject(defs[it])["label"]) ?: biTitle(it) }) { metric = it; extended = null; group = 0 }
            if ("month" in groups) {
                BiSelect("Historical months", listOf(36,48), months, !busy, { "$it complete months" }) { months = it; extended = null; group = 0 }
                Button(onClick = { if (!busy) { busy = true; error = null; extended = null; scope.launch {
                    try {
                        val ranges = BiForecastModel.monthlyRanges(java.time.Instant.parse(period.to), months)
                        val requested = buildJsonObject { put("dataset", query["dataset"]!!); put("metrics", JsonArray(listOf(JsonPrimitive(metric)))); put("group_by", r["group_by"]!!); put("filters", r["filters"] ?: JsonArray(emptyList())); put("limit", 100); put("offset", 0); put("sort", "group"); put("direction", "asc") }
                        val chunks = ranges.map { range -> rpc.biRpc(BiOperation.QUERY, JsonObject(range.args(skill, warehouse) + ("p_query" to requested))) }
                        check(BiForecastModel.history(chunks, metric) != null); extended = chunks; group = 0
                    } catch (e: CancellationException) { throw e } catch (_: Exception) { error = "Historical results unavailable or incomplete. Narrow the query groups." } finally { busy = false }
                } } }, enabled = !busy) { Text(if (busy) "Loading…" else "Load multi-year history") }
                if (extended != null) OutlinedButton(onClick = { extended = null; group = 0 }, enabled = !busy) { Text("Use original analysis") }
            }
            val history = remember(raw, extended, metric) { BiForecastModel.history(extended ?: listOf(raw), metric) }
            val series = history?.series.orEmpty(); val chosen = series.getOrNull(group) ?: series.firstOrNull()
            BiSelect("Forecast group", series.indices.toList(), chosen?.let { series.indexOf(it) }?.takeIf { it >= 0 }, !busy, { series[it].label }) { group = it }
            BiSelect("Future periods", listOf(1,3,6,12), horizon, !busy, { it.toString() }) { horizon = it }
            val unit = biString(biObject(defs[metric])["unit"]); val forecast = if (history != null && chosen != null) BiForecastModel.forecast(chosen.points, history.bucket, horizon, unit in listOf("count", "quantity")) else null
            if (forecast == null) Text("No forecast: at least 14 consecutive, complete, observed time buckets are required. Missing values are not treated as zero.") else {
                Text(forecast.method, style = MaterialTheme.typography.titleMedium); Text("${forecast.observations} observed periods · ${forecast.holdout} validation periods")
                BiLabelValue("Mean absolute error", biNumber(forecast.mae)); BiLabelValue("Last-value baseline error", biNumber(forecast.naiveMae))
                forecast.points.forEach { point -> HorizontalDivider(); Text(point.date.toString()); BiLabelValue("Forecast", biNumber(point.estimate)); BiLabelValue("Lower error band", biNumber(point.low)); BiLabelValue("Upper error band", biNumber(point.high)) }
                Text("The error band is a historical-error heuristic, not a calibrated confidence interval. Stockouts, price changes and external events may invalidate the forecast.", style = MaterialTheme.typography.bodySmall)
            }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        }
    }
}

@Composable
private fun BiNativeScenario() {
    var open by remember { mutableStateOf(false) }; val fields = listOf("Baseline expected units", "Baseline selling price per unit", "Baseline variable cost per unit", "Fixed costs", "Discount (%)", "Assumed volume change (%)", "Assumed unit cost change (%)", "Available units", "Incoming units", "Planned purchase units", "Purchase unit cost")
    val values = remember { mutableStateListOf(*Array(fields.size) { "0" }) }; var result by remember { mutableStateOf<BiScenarioResult?>(null) }; var attempted by remember { mutableStateOf(false) }
    ShopStaffPanel(title = "What-if scenario") {
        OutlinedButton(onClick = { open = !open }) { Text(if (open) "Close scenario model" else "Open scenario model") }
        if (open) {
            Text("Use one currency and unit throughout. The volume change is your assumption, not predicted demand. No transaction is created.", style = MaterialTheme.typography.bodySmall)
            fields.forEachIndexed { i, label -> OutlinedTextField(value = values[i], onValueChange = { values[i] = it.take(24); result = null; attempted = false }, label = { Text(label) }, singleLine = true, modifier = Modifier.fillMaxWidth()) }
            Button(onClick = { attempted = true; val n = values.map { it.toDoubleOrNull() }; result = if (n.any { it == null }) null else { val x = n.filterNotNull(); biScenario(BiScenarioInput(x[0],x[1],x[2],x[3],x[4],x[5],x[6],x[7],x[8],x[9],x[10])) } }) { Text("Calculate scenario") }
            if (attempted && result == null) Text("Enter valid bounded scenario inputs.", color = MaterialTheme.colorScheme.error)
            result?.let { r -> BiLabelValue("Baseline profit", biNumber(r.baseline.profit)); BiLabelValue("Assumed scenario profit", biNumber(r.scenario.profit)); BiLabelValue("Assumed profit change", biNumber(r.profitChange)); BiLabelValue("Break-even units", biNumber(r.scenario.breakEvenUnits)); BiLabelValue("Procurement outlay", biNumber(r.procurementOutlay)); BiLabelValue("Supply shortfall", biNumber(r.stockShortfall)); BiLabelValue("Stock remaining", biNumber(r.stockRemaining)) }
        }
    }
}


@Composable
private fun BiNativeCompare(rpc:RpcClient,skill:BiSkill,period:BiPeriod,warehouse:String?,catalog:JsonObject,left:JsonObject,raw:JsonElement){
    val r=biObject(raw);val groups=biArray(r["group_by"]).mapNotNull(::biString);val metrics=biArray(r["metrics"]).mapNotNull(::biString);val definitions=biObject(r["metric_definitions"])
    val candidates=catalog.keys.filter{d->groups.all{it in biArray(biObject(catalog[d])["dimensions"]).mapNotNull(::biString)}}
    if(metrics.isEmpty()||biBool(r["comparison"])||candidates.isEmpty())return
    var open by remember{mutableStateOf(false)};var right by remember{mutableStateOf(candidates.first())};var lm by remember{mutableStateOf(metrics.first())};var rm by remember{mutableStateOf<String?>(null)};var op by remember{mutableStateOf("side_by_side")};var field by remember{mutableStateOf("none")};var value by remember{mutableStateOf("")};var output by remember{mutableStateOf<JsonElement?>(null)};var busy by remember{mutableStateOf(false)};var error by remember{mutableStateOf<String?>(null)};val scope=rememberCoroutineScope()
    val rd=biObject(catalog[right]);val defs=biObject(rd["metrics"]);val rms=defs.keys.filter{m->biArray(biObject(defs[m])["requires"]).mapNotNull(::biString).all{it in groups}};val selected=rm?.takeIf{it in rms}?:rms.firstOrNull();val dims=biArray(rd["dimensions"]).mapNotNull(::biString)
    val sameUnit=biString(biObject(definitions[lm])["unit"])==biString(biObject(selected?.let{defs[it]})["unit"])
    val operations=buildList{add("side_by_side");add("ratio");if(sameUnit){add("difference");add("sum");add("ratio_pct")};if(biString(left["dataset"]) in listOf("stock_catalogue","warehouse_stock")&&right in listOf("item_sales","warehouse_demand")&&"oem" in groups&&"uom" in groups)add("coverage_days")}
    ShopStaffPanel(title="Align with another dataset"){
        OutlinedButton(onClick={open=!open},enabled=!busy){Text(if(open)"Close comparison" else "Build aligned comparison")}
        if(open){Text("Compare matching groups using the same reporting dates and independently authorized datasets. Maximum 100 groups per side.",style=MaterialTheme.typography.bodySmall)
            BiSelect("Left measure",metrics,lm,!busy,{biString(biObject(definitions[it])["label"])?:biTitle(it)}){lm=it;op="side_by_side"}
            BiSelect("Comparison dataset",candidates,right,!busy,{biString(biObject(catalog[it])["label"])?:biTitle(it)}){right=it;rm=null;field="none";value="";op="side_by_side";output=null}
            BiSelect("Right measure",rms,selected,!busy,{biString(biObject(defs[it])["label"])?:biTitle(it)}){rm=it;op="side_by_side"}
            BiSelect("Operation",operations,op.takeIf{it in operations}?:"side_by_side",!busy,::biTitle){op=it}
            BiSelect("Right filter field",listOf("none")+dims,field,!busy,::biTitle){field=it;value=""}
            if(field!="none")OutlinedTextField(value=value,onValueChange={value=it.take(120)},label={Text("Right filter value")},enabled=!busy,modifier=Modifier.fillMaxWidth())
            Button(onClick={if(!busy&&selected!=null){busy=true;error=null;output=null;scope.launch{try{
                val rightQuery=buildJsonObject{put("dataset",right);put("metrics",JsonArray(listOf(JsonPrimitive(selected))));put("group_by",JsonArray(groups.map{JsonPrimitive(it)}));put("filters",buildJsonArray{if(field!="none")add(buildJsonObject{put("field",field);put("op","eq");put("value",value.trim())})});put("compare",false)}
                val args=JsonObject(period.args(skill,warehouse)+mapOf("p_left" to JsonObject(left+mapOf("compare" to JsonPrimitive(false),"offset" to JsonPrimitive(0),"limit" to JsonPrimitive(100))),"p_right" to rightQuery,"p_left_metric" to JsonPrimitive(lm),"p_right_metric" to JsonPrimitive(selected),"p_operation" to JsonPrimitive(op.takeIf{it in operations}?:"side_by_side")))
                val result=rpc.biRpc(BiOperation.COMPARE,args);check(BiDisplayResult.parse(result)!=null&&biString(biObject(result)["dataset"])=="aligned_comparison");output=result
            }catch(e:CancellationException){throw e}catch(_:Exception){error="Comparison unavailable. Check group compatibility and access."}finally{busy=false}}}},enabled=!busy&&selected!=null&&(field=="none"||value.isNotBlank())){Text("Run aligned comparison")}
            output?.let{BiResultCard(it)};error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
        }
    }
}
