import XCTest
import Foundation
#if SWIFT_PACKAGE
@testable import GTRCustomerCore
#endif

@MainActor
final class StorefrontParityTests: XCTestCase {
    func testDuplicateAddCartLineMergesQtyInsteadOfCreatingSecondEntry() async throws {
        let api = FakeStorefrontApi()
        let cart = try await api.ensureOpenCart(currency: .USD, fulfillmentMode: .immediate, exchangeRate: 1)
        let first = try await api.addCartLine(
            cartId: cart.id,
            stockItemId: FakeStorefrontApi.seedOilFilterId,
            uomId: FakeStorefrontApi.seedUomId,
            qty: 1
        )
        let second = try await api.addCartLine(
            cartId: cart.id,
            stockItemId: FakeStorefrontApi.seedOilFilterId,
            uomId: FakeStorefrontApi.seedUomId,
            qty: 2
        )
        XCTAssertEqual(first, second)
        let updated = try await api.loadOpenCart()
        XCTAssertEqual(updated?.lines.count, 1)
        XCTAssertEqual(updated?.lines.first?.qty, 3)
    }

    func testSetCartLineQtyUpdatesAndRemovesAtZero() async throws {
        let api = FakeStorefrontApi()
        let cart = try await api.ensureOpenCart(currency: .USD, fulfillmentMode: .immediate, exchangeRate: 1)
        let lineId = try await api.addCartLine(
            cartId: cart.id,
            stockItemId: FakeStorefrontApi.seedOilFilterId,
            uomId: FakeStorefrontApi.seedUomId,
            qty: 1
        )
        _ = try await api.setCartLineQty(lineId: lineId, qty: 4)
        var open = try await api.loadOpenCart()
        XCTAssertEqual(open?.lines.first?.qty, 4)

        _ = try await api.setCartLineQty(lineId: lineId, qty: 0)
        open = try await api.loadOpenCart()
        XCTAssertTrue(open?.lines.isEmpty ?? false)
    }

    func testCollectionWarehousesDefaultToShopStockAndSwitchToWarehouse2Remote() async throws {
        let api = FakeStorefrontApi()
        let warehouses = try await api.listPublicCollectionWarehouses()
        XCTAssertEqual(warehouses.count, 2)
        XCTAssertEqual(warehouses[0].name, "Shop Stock")
        XCTAssertFalse(warehouses[0].isRemote)
        XCTAssertEqual(warehouses[1].name, "Warehouse 2 (Remote)")
        XCTAssertTrue(warehouses[1].isRemote)

        let cart = try await api.ensureOpenCart(currency: .USD, fulfillmentMode: .immediate, exchangeRate: 1)
        XCTAssertEqual(cart.warehouseId, FakeStorefrontApi.seedWarehouseId)
        _ = try await api.setCartWarehouse(cartId: cart.id, warehouseId: FakeStorefrontApi.seedRemoteWarehouseId)
        let reloaded = try await api.loadOpenCart()
        XCTAssertEqual(reloaded?.warehouseId, FakeStorefrontApi.seedRemoteWarehouseId)

        let stock = try await api.listPublicItemCollectionStock(stockItemIds: [FakeStorefrontApi.seedOilFilterId])
        XCTAssertEqual(stock[FakeStorefrontApi.seedOilFilterId]?[FakeStorefrontApi.seedWarehouseId], 10)
        XCTAssertEqual(stock[FakeStorefrontApi.seedOilFilterId]?[FakeStorefrontApi.seedRemoteWarehouseId], 0)
    }

    func testCancelCommerceOrderClearsReservationAndMarksUnpaidCancelled() async throws {
        let api = FakeStorefrontApi()
        let cart = try await api.ensureOpenCart(currency: .USD, fulfillmentMode: .immediate, exchangeRate: 1)
        _ = try await api.addCartLine(
            cartId: cart.id,
            stockItemId: FakeStorefrontApi.seedOilFilterId,
            uomId: FakeStorefrontApi.seedUomId,
            qty: 1
        )
        let orderId = try await api.checkoutCart(cartId: cart.id)
        let fresh = try await api.ensureOpenCart(currency: .USD, fulfillmentMode: .immediate, exchangeRate: 1)
        api.attachCheckoutOrderForTest(orderId)
        let locked = try await api.loadOpenCart()
        XCTAssertEqual(locked?.checkoutOrderId, orderId)

        let state = try await api.cancelCommerceOrder(orderId: orderId)
        XCTAssertEqual(state, "cancelled")
        let unlocked = try await api.loadOpenCart()
        XCTAssertEqual(unlocked?.id, fresh.id)
        XCTAssertNil(unlocked?.checkoutOrderId)
        let order = try await api.getOrder(invoiceId: orderId)
        XCTAssertEqual(order.status, "cancelled")
    }

    func testVehicleArtworkCatalogExcludesGtrOnHomeAndKeepsAllModelsInDirectory() {
        let rows = [
            VehicleMasterRow(id: "1", vinPrefix: "JN1", chassisCode: "D40", engineCode: "YD25", productionYear: 2010, modelVariant: "NAVARA"),
            VehicleMasterRow(id: "2", vinPrefix: "JN1", chassisCode: "T31", engineCode: "QR25DE", productionYear: 2010, modelVariant: "X-TRAIL"),
            VehicleMasterRow(id: "3", vinPrefix: "JN1", chassisCode: "R35", engineCode: "VR38DETT", productionYear: 2012, modelVariant: "GT-R"),
        ]
        let home = VehicleArtworkCatalog.buildShopByModels(rows, excludeGtr: true)
        XCTAssertEqual(home.map(\.displayName), ["NAVARA", "X-TRAIL"])

        let directory = VehicleArtworkCatalog.buildShopByModels(rows, excludeGtr: false)
        XCTAssertEqual(directory.map(\.displayName), ["GT-R", "NAVARA", "X-TRAIL"])

        XCTAssertEqual(
            VehicleArtworkCatalog.modelArtworkPublicUrl(model: "Navara", generation: "D40", supabaseURL: "https://api.nissangtrauto.co.zw"),
            "https://api.nissangtrauto.co.zw/storage/v1/object/public/vehicle-artwork/nissan_navara_d40.webp"
        )
        XCTAssertEqual(
            VehicleArtworkCatalog.modelArtworkPublicUrl(model: "X-Trail", generation: "T31", supabaseURL: "https://api.nissangtrauto.co.zw"),
            "https://api.nissangtrauto.co.zw/storage/v1/object/public/vehicle-artwork/nissan_x_trail_t31.webp"
        )
        XCTAssertEqual(
            VehicleArtworkCatalog.modelArtworkPublicUrl(model: "GT-R", generation: "R35", supabaseURL: "https://api.nissangtrauto.co.zw"),
            "https://api.nissangtrauto.co.zw/storage/v1/object/public/vehicle-artwork/nissan_gt_r_r35.webp"
        )
    }

    func testProductImageURLResolverHandlesAbsoluteAndRelativePaths() {
        XCTAssertEqual(
            ProductImageURLResolver.resolve("https://cdn.nissangtrauto.co.zw/items/oil-filter.webp", supabaseURL: "https://api.nissangtrauto.co.zw"),
            "https://cdn.nissangtrauto.co.zw/items/oil-filter.webp"
        )
        XCTAssertEqual(
            ProductImageURLResolver.resolve("/items/15208.webp", supabaseURL: "https://api.nissangtrauto.co.zw/"),
            "https://api.nissangtrauto.co.zw/storage/v1/object/public/product-images/items/15208.webp"
        )
        XCTAssertNil(ProductImageURLResolver.resolve("   ", supabaseURL: "https://api.nissangtrauto.co.zw"))
    }
}
