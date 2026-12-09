package co.zw.nissangtr.management.sync

import com.powersync.db.schema.Column
import com.powersync.db.schema.Schema
import com.powersync.db.schema.Table

/** Mirrors the qualified management-read-v1 contract. IDs are implicit; decimal values stay text. */
internal object ManagementSyncSchema {
    val schema = Schema(listOf(
        Table("customer_price_overrides", listOf(
            Column.text("customer_id"),
            Column.text("stock_item_id"),
            Column.text("unit_price"),
        )),
        Table("customers", listOf(
            Column.text("display_name"),
            Column.text("phone_e164"),
            Column.text("email"),
            Column.text("price_list_id"),
            Column.text("credit_limit"),
            Column.integer("credit_hold"),
            Column.text("currency"),
        )),
        Table("delivery_jobs", listOf(
            Column.text("delivery_note_id"),
            Column.text("status"),
            Column.text("dispatched_at"),
            Column.text("completed_at"),
        )),
        Table("delivery_locations", listOf(
            Column.text("delivery_job_id"),
            Column.real("lat"),
            Column.real("lng"),
            Column.text("recorded_at"),
        )),
        Table("delivery_note_lines", listOf(
            Column.text("delivery_note_id"),
            Column.text("sales_invoice_line_id"),
            Column.text("stock_item_id"),
            Column.text("uom_id"),
            Column.text("qty"),
            Column.text("qty_base"),
        )),
        Table("delivery_notes", listOf(
            Column.text("sales_invoice_id"),
            Column.text("document_number"),
            Column.text("status"),
            Column.text("created_at"),
            Column.text("submitted_at"),
        )),
        Table("pick_list_lines", listOf(
            Column.text("pick_list_id"),
            Column.text("sales_invoice_line_id"),
            Column.text("stock_item_id"),
            Column.text("uom_id"),
            Column.text("qty_requested"),
            Column.text("qty_picked"),
        )),
        Table("pick_lists", listOf(
            Column.text("sales_invoice_id"),
            Column.text("status"),
            Column.text("warehouse_id"),
            Column.text("created_at"),
        )),
        Table("pos_cart_lines", listOf(
            Column.text("cart_id"),
            Column.text("stock_item_id"),
            Column.text("parent_line_id"),
            Column.integer("is_core_charge"),
            Column.text("uom_id"),
            Column.text("qty"),
            Column.text("qty_base"),
            Column.text("unit_price"),
            Column.text("line_total"),
            Column.text("qty_fulfilled"),
            Column.text("created_at"),
        )),
        Table("pos_carts", listOf(
            Column.text("document_number"),
            Column.text("customer_id"),
            Column.text("warehouse_id"),
            Column.text("currency"),
            Column.text("exchange_rate_applied"),
            Column.text("status"),
            Column.text("created_by"),
            Column.text("created_at"),
            Column.text("updated_at"),
        )),
        Table("price_list_items", listOf(
            Column.text("price_list_id"),
            Column.text("stock_item_id"),
            Column.text("unit_price"),
        )),
        Table("price_lists", listOf(
            Column.text("name"),
            Column.text("currency"),
            Column.integer("is_active"),
        )),
        Table("sales_invoice_lines", listOf(
            Column.text("invoice_id"),
            Column.text("stock_item_id"),
            Column.text("uom_id"),
            Column.text("qty"),
            Column.text("qty_base"),
            Column.text("unit_price"),
            Column.text("line_total"),
        )),
        Table("sales_invoices", listOf(
            Column.text("doc_type"),
            Column.text("status"),
            Column.text("document_number"),
            Column.text("customer_id"),
            Column.text("warehouse_id"),
            Column.text("currency"),
            Column.text("exchange_rate_applied"),
            Column.text("fulfillment_mode"),
            Column.text("subtotal"),
            Column.text("created_at"),
        )),
        Table("stock_items", listOf(
            Column.text("oem_part_number"),
            Column.text("description"),
            Column.text("base_uom_id"),
            Column.integer("requires_serial"),
        )),
        Table("stock_levels", listOf(
            Column.text("warehouse_id"),
            Column.text("stock_item_id"),
            Column.text("quantity"),
        )),
        Table("stock_reconciliation_lines", listOf(
            Column.text("stock_reconciliation_id"),
            Column.text("stock_item_id"),
            Column.text("system_qty"),
            Column.text("counted_qty"),
            Column.text("variance_qty"),
        )),
        Table("stock_reconciliations", listOf(
            Column.text("warehouse_id"),
            Column.text("scope"),
            Column.text("status"),
            Column.text("currency"),
            Column.text("exchange_rate_applied"),
            Column.text("notes"),
            Column.text("created_at"),
        )),
        Table("uoms", listOf(
            Column.text("code"),
            Column.text("name"),
        )),
        Table("warehouses", listOf(
            Column.text("code"),
            Column.text("name"),
        )),
    ))
    val streams: List<String> get() = schema.tables.map { "management_" + it.name }
    private val allowedStreams = mapOf(
        "admin" to listOf("management_customer_price_overrides", "management_customers", "management_delivery_jobs", "management_delivery_locations", "management_delivery_note_lines", "management_delivery_notes", "management_pick_list_lines", "management_pick_lists", "management_pos_cart_lines", "management_pos_carts", "management_price_list_items", "management_price_lists", "management_sales_invoice_lines", "management_sales_invoices", "management_stock_items", "management_stock_levels", "management_stock_reconciliation_lines", "management_stock_reconciliations", "management_uoms", "management_warehouses"),
        "dispatcher" to listOf("management_delivery_jobs", "management_delivery_locations", "management_delivery_note_lines", "management_delivery_notes", "management_pick_list_lines", "management_pick_lists", "management_price_list_items", "management_price_lists", "management_stock_items", "management_stock_levels", "management_uoms", "management_warehouses"),
        "finance" to listOf("management_customer_price_overrides", "management_customers", "management_price_list_items", "management_price_lists", "management_sales_invoice_lines", "management_sales_invoices", "management_stock_items", "management_stock_levels", "management_stock_reconciliation_lines", "management_stock_reconciliations", "management_uoms", "management_warehouses"),
        "sales" to listOf("management_customer_price_overrides", "management_customers", "management_delivery_note_lines", "management_delivery_notes", "management_pick_list_lines", "management_pick_lists", "management_pos_cart_lines", "management_pos_carts", "management_price_list_items", "management_price_lists", "management_sales_invoice_lines", "management_sales_invoices", "management_stock_items", "management_stock_levels", "management_uoms", "management_warehouses"),
        "warehouse" to listOf("management_delivery_jobs", "management_delivery_locations", "management_delivery_note_lines", "management_delivery_notes", "management_pick_list_lines", "management_pick_lists", "management_pos_cart_lines", "management_pos_carts", "management_price_list_items", "management_price_lists", "management_sales_invoice_lines", "management_sales_invoices", "management_stock_items", "management_stock_levels", "management_stock_reconciliation_lines", "management_stock_reconciliations", "management_uoms", "management_warehouses"),
    )
    fun streamsFor(role: String): List<String> = allowedStreams[role].orEmpty()
}
