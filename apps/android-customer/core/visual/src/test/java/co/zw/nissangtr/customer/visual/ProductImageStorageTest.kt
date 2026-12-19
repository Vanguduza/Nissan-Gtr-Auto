package co.zw.nissangtr.customer.visual

import org.junit.Assert.assertEquals
import org.junit.Test

class ProductImageStorageTest {
    @Test
    fun returnsAbsoluteUrlsDirectlyWithoutPrependingStorageBase() {
        ProductImageStorage.configure("https://example.supabase.co")
        assertEquals(
            "https://cdn.nissangtrauto.co.zw/items/oil-filter.jpg",
            ProductImageStorage.publicUrl("https://cdn.nissangtrauto.co.zw/items/oil-filter.jpg"),
        )
        assertEquals(
            "http://example.org/part.png",
            ProductImageStorage.publicUrl("http://example.org/part.png"),
        )
    }

    @Test
    fun prependsConfiguredBucketBaseForRelativeStoragePaths() {
        ProductImageStorage.configure("https://example.supabase.co/")
        assertEquals(
            "https://example.supabase.co/storage/v1/object/public/product-images/items/15208.jpg",
            ProductImageStorage.publicUrl("/items/15208.jpg"),
        )
        assertEquals(null, ProductImageStorage.publicUrl("   "))
    }
}
