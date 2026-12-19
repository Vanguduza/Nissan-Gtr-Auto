package co.zw.nissangtr.customer.rpc

/**
 * Canonical Postgres RPC names mirroring web storefront + chat helpers.
 * Live: [SupabaseRpcClient] → `client.postgrest.rpc(RpcNames.X, params)`.
 * Fallback: [FakeRpcClient].
 */
object RpcNames {
    /** Four-way catalog lookup — mirrors apps/web/lib/catalog-search.ts */
    const val SEARCH_CATALOG = "search_catalog"

    /** Megazip hierarchy browse — mirrors apps/web/lib/catalog-hierarchy.ts */
    const val LIST_CATALOG_MAKERS = "list_catalog_makers"
    const val LIST_CATALOG_MODELS = "list_catalog_models"
    const val LIST_CATALOG_VARIANTS = "list_catalog_variants"
    const val LIST_CATALOG_SECTIONS = "list_catalog_sections"
    const val GET_CATALOG_DIAGRAM = "get_catalog_diagram"

    const val CREATE_CUSTOMER_CART = "create_customer_cart"
    const val ADD_CUSTOMER_CART_LINE = "add_customer_cart_line"
    const val SET_CUSTOMER_CART_LINE_QTY = "set_customer_cart_line_qty"
    const val SET_CUSTOMER_CART_WAREHOUSE = "set_customer_cart_warehouse"
    const val CANCEL_CUSTOMER_COMMERCE_ORDER = "cancel_customer_commerce_order"
    const val LIST_PUBLIC_COLLECTION_WAREHOUSES = "list_public_collection_warehouses"
    const val LIST_PUBLIC_ITEM_COLLECTION_STOCK = "list_public_item_collection_stock"
    const val LIST_STOREFRONT_HOME_CAROUSEL = "list_storefront_home_carousel"
    const val LIST_STOREFRONT_HOME_RAILS = "list_storefront_home_rails"
    const val CHECKOUT_CUSTOMER_CART = "checkout_customer_cart"

    /** Reserve-first checkout: holds stock while the customer pays online. */
    const val PREPARE_CUSTOMER_CHECKOUT = "prepare_customer_checkout"
    const val SET_CUSTOMER_CART_DELIVERY_PAYMENT_METHOD = "set_customer_cart_delivery_payment_method"

    /** Pay on delivery: invoices now; the driver collects at the door. */
    const val CHECKOUT_CUSTOMER_CART_V2 = "checkout_customer_cart_v2"
    const val GET_CUSTOMER_ORDER = "get_customer_order"
    const val LIST_CUSTOMER_CASES = "list_gtr_customer_cases"
    const val SUBMIT_CUSTOMER_RETURN = "submit_gtr_customer_return"
    const val CUSTOMER_RETURN_WRITE_STATUS = "get_gtr_customer_return_write_status"
    const val ABANDON_CUSTOMER_RETURN_WRITE = "abandon_gtr_customer_return_write"

    /** Official daily ZiG rate (ZiG per 1 USD) — mirrors web `fetchZigExchangeRate`. */
    const val GET_ZIG_EXCHANGE_RATE = "get_zig_exchange_rate"

    const val CREATE_CUSTOMER_CONTIPAY_INTENT = "create_customer_contipay_intent"
    const val CREATE_CUSTOMER_PAYNOW_INTENT = "create_customer_paynow_intent"
    const val CREATE_CUSTOMER_ECOCASH_INTENT = "create_customer_ecocash_intent"

    const val UPSERT_CUSTOMER_GARAGE_VEHICLE = "upsert_customer_garage_vehicle"
    const val DELETE_CUSTOMER_GARAGE_VEHICLE = "delete_customer_garage_vehicle"

    // Live chat — mirrors packages/supabase-client/src/chat.ts CHAT_RPC
    const val START_CHAT_THREAD = "start_chat_thread"
    const val POST_CHAT_MESSAGE = "post_gtr_chat_message"
    const val CHAT_WRITE_STATUS = "get_gtr_chat_write_status"
    const val MARK_CHAT_THREAD_READ = "mark_chat_thread_read"
    const val CHAT_UNREAD_COUNT = "chat_unread_count"
    const val GET_MY_WHATSAPP_LINK = "get_my_gtr_waha_customer_link"
    const val CAN_START_WHATSAPP_LINK = "can_start_gtr_waha_customer_link"
    const val START_WHATSAPP_LINK = "start_gtr_waha_customer_link"
    const val CONFIRM_WHATSAPP_LINK = "confirm_gtr_waha_customer_link"
    const val REVOKE_WHATSAPP_LINK = "revoke_my_gtr_waha_customer_link"
    const val LIST_MY_WHATSAPP_MESSAGES = "list_my_gtr_waha_conversation"

    /**
     * Privacy-safe last point + ETA for an active (`dispatched`) job.
     * Args: `p_delivery_job_id` and/or `p_token` (share link). Never returns a trail.
     * Mirrors packages/supabase-client DELIVERY_RPC.getTrackPoint.
     */
    const val GET_DELIVERY_TRACK_POINT = "get_delivery_track_point"

    // Wishlist — mirrors apps/web/lib/customer-wishlist.ts + AuthZ migrations
    const val ADD_CUSTOMER_WISHLIST_ITEM = "add_customer_wishlist_item"
    const val REMOVE_CUSTOMER_WISHLIST_ITEM = "remove_customer_wishlist_item"
    const val SET_WISHLIST_NOTIFY_WHEN_IN_STOCK = "set_wishlist_notify_when_in_stock"
    const val WISHLIST_MOVE_TO_CART = "wishlist_move_to_cart"

    // Compare — mirrors customer-compare.ts
    const val LIST_CUSTOMER_COMPARE_ITEMS = "list_customer_compare_items"
    const val ADD_CUSTOMER_COMPARE_ITEM = "add_customer_compare_item"
    const val REMOVE_CUSTOMER_COMPARE_ITEM = "remove_customer_compare_item"

    // Reviews — mirrors customer-reviews.ts
    const val SUBMIT_CUSTOMER_PRODUCT_REVIEW = "submit_customer_product_review"
    const val GET_PRODUCT_REVIEW_STATS = "get_product_review_stats"
    const val ADD_CUSTOMER_PRODUCT_REVIEW_PHOTO = "add_customer_product_review_photo"

    // Addresses — mirrors apps/web/lib/customer-storefront.ts + migration 20260724171000
    const val UPSERT_CUSTOMER_ADDRESS = "upsert_customer_address"
    const val DELETE_CUSTOMER_ADDRESS = "delete_customer_address"

    /** Storage bucket for review photo object keys (`{review_id}/{uuid}.jpg`). */
    const val REVIEW_PHOTOS_BUCKET = "review-photos"

    /** EPC diagram assets — mirrors web `catalog-diagrams`. */
    const val CATALOG_DIAGRAMS_BUCKET = "catalog-diagrams"

    // Profile — mirrors apps/web/lib/customer-storefront.ts
    const val UPDATE_OWN_CUSTOMER_PROFILE = "update_own_customer_profile"
    const val SET_OWN_MARKETING_OPT_IN = "set_own_marketing_opt_in"

    /**
     * Idempotent retail `customers` row for auth.uid() — call after OAuth when
     * `_current_customer_id()` / [SupabaseRpcClient.currentCustomerId] is null.
     */
    const val ENSURE_OWN_CUSTOMER = "ensure_own_customer"

    // Loyalty / returns — mirrors web customer-storefront.ts
    const val GET_LOYALTY_BALANCE = "get_loyalty_balance"
    const val POST_CUSTOMER_RETURN_CREDIT_NOTE = "post_customer_return_credit_note"

    /** Edge Function — Meili catalog search proxy (optional; FTS via SEARCH_CATALOG). */
    const val CATALOG_SEARCH_MEILI_FN = "catalog-search-meili"

    /** Soft cap matching `_customer_compare_max_items()`. */
    const val MAX_COMPARE_ITEMS = 8
}
