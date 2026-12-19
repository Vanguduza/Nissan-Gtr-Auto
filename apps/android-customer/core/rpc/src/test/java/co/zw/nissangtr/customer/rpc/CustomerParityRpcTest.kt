package co.zw.nissangtr.customer.rpc

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CustomerParityRpcTest {
    @Test
    fun duplicateAddCartLineMergesQtyInsteadOfCreatingSecondEntry() = runBlocking {
        val rpc = FakeRpcClient()
        val cart = rpc.ensureOpenCart()
        val firstLineId = rpc.addCustomerCartLine(
            cartId = cart.id,
            stockItemId = FakeRpcClient.SEED_OIL_FILTER_ID,
            uomId = FakeRpcClient.SEED_UOM_ID,
            qty = 1.0,
        )
        val secondLineId = rpc.addCustomerCartLine(
            cartId = cart.id,
            stockItemId = FakeRpcClient.SEED_OIL_FILTER_ID,
            uomId = FakeRpcClient.SEED_UOM_ID,
            qty = 2.0,
        )
        assertEquals(firstLineId, secondLineId)
        val updated = rpc.getOpenCart()!!
        assertEquals(1, updated.lines.size)
        assertEquals(3.0, updated.lines.first().qty, 0.0001)
    }

    @Test
    fun setCustomerCartLineQtyUpdatesAndRemovesParentWithCoreDeposit() = runBlocking {
        val rpc = FakeRpcClient()
        val (_, lineId) = rpc.addCustomerCartLineByOem("23300-AL510", 1.0)
        assertEquals(2, rpc.getOpenCart()!!.lines.size)

        rpc.setCustomerCartLineQty(lineId, 3.0)
        val afterUpdate = rpc.getOpenCart()!!.lines
        assertEquals(2, afterUpdate.size)
        assertTrue(afterUpdate.all { it.qty == 3.0 })

        rpc.setCustomerCartLineQty(lineId, 0.0)
        assertTrue(rpc.getOpenCart()!!.lines.isEmpty())
    }

    @Test
    fun collectionWarehousesDefaultToShopStockAndSwitchToRemoteWarehouse2() = runBlocking {
        val rpc = FakeRpcClient()
        val warehouses = rpc.listPublicCollectionWarehouses()
        assertEquals(2, warehouses.size)
        assertEquals("Shop Stock", warehouses[0].name)
        assertEquals(false, warehouses[0].isRemote)
        assertEquals("Warehouse 2 (Remote)", warehouses[1].name)
        assertEquals(true, warehouses[1].isRemote)

        val cart = rpc.ensureOpenCart()
        assertEquals(FakeRpcClient.SEED_WAREHOUSE_ID, cart.warehouseId)
        rpc.setCustomerCartWarehouse(cart.id, FakeRpcClient.SEED_REMOTE_WAREHOUSE_ID)
        assertEquals(FakeRpcClient.SEED_REMOTE_WAREHOUSE_ID, rpc.getOpenCart()!!.warehouseId)

        val stock = rpc.listPublicItemCollectionStock(listOf(FakeRpcClient.SEED_OIL_FILTER_ID))
        assertEquals(10.0, stock[FakeRpcClient.SEED_OIL_FILTER_ID]?.get(FakeRpcClient.SEED_WAREHOUSE_ID) ?: -1.0, 0.0001)
        assertEquals(0.0, stock[FakeRpcClient.SEED_OIL_FILTER_ID]?.get(FakeRpcClient.SEED_REMOTE_WAREHOUSE_ID) ?: -1.0, 0.0001)
    }

    @Test
    fun cancelCustomerCommerceOrderClearsCheckoutReservationAndMarksUnpaidCancelled() = runBlocking {
        val rpc = FakeRpcClient()
        val cart = rpc.ensureOpenCart()
        rpc.addCustomerCartLine(
            cartId = cart.id,
            stockItemId = FakeRpcClient.SEED_OIL_FILTER_ID,
            uomId = FakeRpcClient.SEED_UOM_ID,
            qty = 1.0,
        )
        val invoiceId = rpc.checkoutCustomerCart(cart.id)
        val freshCart = rpc.ensureOpenCart()
        rpc.attachCheckoutOrderForTest(invoiceId)
        assertEquals(invoiceId, rpc.getOpenCart()!!.checkoutOrderId)

        val result = rpc.cancelCustomerCommerceOrder(invoiceId)
        assertEquals("cancelled", result)
        assertNull(rpc.getOpenCart()!!.checkoutOrderId)
        assertEquals("cancelled", rpc.getCustomerOrder(invoiceId).status)
        assertEquals(freshCart.id, rpc.getOpenCart()!!.id)
    }
}
