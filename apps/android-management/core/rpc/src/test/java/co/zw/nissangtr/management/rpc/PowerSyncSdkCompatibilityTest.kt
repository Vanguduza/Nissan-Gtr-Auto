package co.zw.nissangtr.management.rpc

import com.powersync.PowerSyncDatabase
import com.powersync.db.schema.Column
import com.powersync.db.schema.Schema
import com.powersync.db.schema.Table
import com.powersync.sync.SyncStreamSubscription
import org.junit.Assert.assertEquals
import org.junit.Test

/** SDK/API qualification only. No database file, credentials or service connection. */
class PowerSyncSdkCompatibilityTest {
    @Test
    fun schemaRetainsExpectedTableAndImplicitId() {
        val schema = Schema(Table("stock_levels", listOf(
            Column.text("warehouse_id"),
            Column.text("stock_item_id"),
            Column.text("quantity"),
        )))
        schema.validate()
        assertEquals("stock_levels", schema.tables.single().name)
        assertEquals(listOf("warehouse_id", "stock_item_id", "quantity"),
            schema.tables.single().columns.map { it.name })
    }

    // Compile against the real stable Stream and hard-clear API.
    private suspend fun subscribe(db: PowerSyncDatabase): SyncStreamSubscription =
        db.syncStream("management_stock_levels").subscribe()

    private suspend fun clearAndClose(db: PowerSyncDatabase) {
        db.disconnectAndClear(clearLocal = true, soft = false)
        db.close()
    }
}
