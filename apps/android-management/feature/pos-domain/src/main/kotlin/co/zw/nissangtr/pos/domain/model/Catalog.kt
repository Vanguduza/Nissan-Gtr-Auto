package co.zw.nissangtr.pos.domain.model

/**
 * A sellable part as the catalogue returns it. [price] is null when the shop has no price for it
 * yet; [saleableQty] is null when stock is unknown (e.g. an EPC-only part).
 */
data class CatalogPart(
    val stockItemId: String?,
    val oemPartNumber: String,
    val name: String,
    val price: Money?,
    val saleableQty: Double?,
    val imageUrl: String?,
    val otherBranchesQty: Double? = null,
) {
    /** Normalised OEM number used to match pins, best sellers and cart lines. */
    val oemKey: String get() = oemPartNumber.trim().uppercase()

    /** Known to have none on hand (null = not known, e.g. a catalogue-only hit). */
    val outOfStock: Boolean get() = saleableQty != null && saleableQty <= 0.0
    val canAdd: Boolean get() = stockItemId != null && price != null && !outOfStock
}

/** Discovery category tile. [query] seeds a real catalogue search — never canned results. */
data class Category(
    val id: String,
    val label: String,
    val query: String,
)
