-- 2-warehouse topology: Shop Stock (MAIN / WH1, store warehouse) and
-- Warehouse 2 (Remote) (WH2, independent remote collection point).
-- Internal QUAR quarantine remains active for warranty/damaged holds and is
-- excluded from all selling and customer collection-point listings.

ALTER TABLE public.warehouses
  ADD COLUMN IF NOT EXISTS is_remote boolean NOT NULL DEFAULT false;

ALTER TABLE public.warehouses
  ADD COLUMN IF NOT EXISTS collection_point text;

UPDATE public.warehouses
SET name = 'Shop Stock',
    role_code = 'WH1',
    is_remote = false,
    collection_point = 'Shop counter (main store)'
WHERE code = 'MAIN';

UPDATE public.warehouses
SET name = 'Warehouse 2 (Remote)',
    role_code = 'WH2',
    is_remote = true,
    collection_point = 'Warehouse 2 (Remote collection point)'
WHERE code = 'WH2';

UPDATE public.warehouses
SET is_remote = false,
    collection_point = NULL
WHERE is_quarantine = true;

COMMENT ON COLUMN public.warehouses.role_code IS
  'WH1 = Shop Stock (store warehouse); WH2 = Warehouse 2 (Remote collection point with independent stock); set by ops.';

COMMENT ON COLUMN public.warehouses.is_remote IS
  'false = Shop Stock store warehouse; true = independent remote collection warehouse.';

COMMENT ON COLUMN public.warehouses.collection_point IS
  'Customer-facing pickup location description for Click & Collect.';

-- Public listing of active non-quarantine collection points (Shop Stock first).
CREATE OR REPLACE FUNCTION public.list_public_collection_warehouses()
RETURNS TABLE (
  id uuid,
  code text,
  name text,
  is_remote boolean,
  collection_point text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    w.id,
    w.code::text,
    w.name,
    w.is_remote,
    COALESCE(NULLIF(trim(w.collection_point), ''), w.name) AS collection_point
  FROM public.warehouses w
  WHERE w.is_active = true
    AND COALESCE(w.is_quarantine, false) = false
  ORDER BY w.is_remote ASC, (w.code = 'MAIN') DESC, w.code ASC, w.id ASC;
$$;

REVOKE ALL ON FUNCTION public.list_public_collection_warehouses() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_public_collection_warehouses() TO anon, authenticated;

-- Public per-warehouse availability for up to 100 requested stock items so
-- customers and mobile apps see independent Shop Stock vs Warehouse 2 (Remote) stock.
CREATE OR REPLACE FUNCTION public.list_public_item_collection_stock(
  p_stock_item_ids uuid[]
)
RETURNS TABLE (
  stock_item_id uuid,
  warehouse_id uuid,
  warehouse_code text,
  warehouse_name text,
  is_remote boolean,
  collection_point text,
  qty_available numeric
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH requested AS (
    SELECT DISTINCT unnest(COALESCE(p_stock_item_ids[1:100], ARRAY[]::uuid[])) AS id
  )
  SELECT
    si.id AS stock_item_id,
    w.id AS warehouse_id,
    w.code::text AS warehouse_code,
    w.name AS warehouse_name,
    w.is_remote,
    COALESCE(NULLIF(trim(w.collection_point), ''), w.name) AS collection_point,
    GREATEST(public.get_inventory_available_quantity(si.id, w.id), 0)::numeric AS qty_available
  FROM requested req
  JOIN public.stock_items si ON si.id = req.id
  CROSS JOIN public.warehouses w
  WHERE w.is_active = true
    AND COALESCE(w.is_quarantine, false) = false
  ORDER BY si.id ASC, w.is_remote ASC, (w.code = 'MAIN') DESC, w.code ASC, w.id ASC;
$$;

REVOKE ALL ON FUNCTION public.list_public_item_collection_stock(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_public_item_collection_stock(uuid[]) TO anon, authenticated;

-- Authenticated customers can switch their open storefront cart between
-- Shop Stock and Warehouse 2 (Remote). Unpaid checkout reservations unlock first.
CREATE OR REPLACE FUNCTION public.set_customer_cart_warehouse(
  p_cart_id uuid,
  p_warehouse_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cust uuid := public._current_customer_id();
  v_cart public.pos_carts%ROWTYPE;
BEGIN
  IF v_cust IS NULL THEN
    RAISE EXCEPTION 'customer profile required';
  END IF;
  IF p_cart_id IS NULL OR p_warehouse_id IS NULL THEN
    RAISE EXCEPTION 'cart_id and warehouse_id required';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.warehouses w
    WHERE w.id = p_warehouse_id
      AND w.is_active = true
      AND COALESCE(w.is_quarantine, false) = false
  ) THEN
    RAISE EXCEPTION 'saleable warehouse not found or inactive';
  END IF;

  SELECT *
  INTO v_cart
  FROM public.pos_carts
  WHERE id = p_cart_id
    AND customer_id = v_cust
    AND channel = 'storefront'
    AND status = 'open'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'open storefront cart not found';
  END IF;

  IF v_cart.checkout_order_id IS NOT NULL THEN
    PERFORM private.unlock_storefront_cart_if_unpaid(p_cart_id, v_cust);
    SELECT *
    INTO v_cart
    FROM public.pos_carts
    WHERE id = p_cart_id
    FOR UPDATE;
    IF v_cart.status <> 'open' OR v_cart.checkout_order_id IS NOT NULL THEN
      RAISE EXCEPTION 'Cart checkout has already completed; start a new cart.';
    END IF;
  END IF;

  UPDATE public.pos_carts
  SET warehouse_id = p_warehouse_id
  WHERE id = p_cart_id;

  RETURN p_warehouse_id;
END;
$$;

REVOKE ALL ON FUNCTION public.set_customer_cart_warehouse(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_customer_cart_warehouse(uuid, uuid) TO authenticated;

-- Guest Click & Collect quote scoped to an explicit collection warehouse (or auto if NULL).
CREATE OR REPLACE FUNCTION public.quote_guest_cart_at_warehouse(
  p_lines jsonb,
  p_warehouse_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_wh public.warehouses%ROWTYPE;
  v_quote jsonb;
BEGIN
  IF p_warehouse_id IS NULL THEN
    RETURN public.quote_guest_cart(p_lines);
  END IF;

  SELECT *
  INTO v_wh
  FROM public.warehouses w
  WHERE w.id = p_warehouse_id
    AND w.is_active = true
    AND COALESCE(w.is_quarantine, false) = false;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'One or more products are unavailable at this collection warehouse';
  END IF;

  v_quote := private.guest_retail_quote_at_warehouse(p_lines, v_wh.id);
  RETURN v_quote || jsonb_build_object(
    'pickup_location', v_wh.name,
    'collection_point', COALESCE(NULLIF(trim(v_wh.collection_point), ''), v_wh.name),
    'is_remote', v_wh.is_remote
  );
END;
$$;

REVOKE ALL ON FUNCTION public.quote_guest_cart_at_warehouse(jsonb, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.quote_guest_cart_at_warehouse(jsonb, uuid) TO anon, authenticated;

-- Guest Click & Collect checkout pinned to an explicit collection warehouse (or auto if NULL).
CREATE OR REPLACE FUNCTION public.checkout_guest_cart_at_warehouse(
  p_request_id uuid,
  p_token text,
  p_lines jsonb,
  p_expected_total numeric,
  p_name text,
  p_phone text,
  p_warehouse_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_quote jsonb;
  v_line jsonb;
  v_cust uuid;
  v_cart uuid;
  v_order uuid;
  v_wh public.warehouses%ROWTYPE;
  v_retail uuid;
  v_uom uuid;
  v_line_id uuid;
  v_existing jsonb;
  v_phone_hash bytea;
BEGIN
  IF p_warehouse_id IS NULL THEN
    RETURN public.checkout_guest_cart(
      p_request_id, p_token, p_lines, p_expected_total, p_name, p_phone
    );
  END IF;

  IF p_request_id IS NULL OR coalesce(p_token, '') !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Secure checkout reference required';
  END IF;
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Use the signed-in checkout';
  END IF;
  IF length(trim(coalesce(p_name, ''))) NOT BETWEEN 2 AND 100
     OR coalesce(p_phone, '') !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'Enter a name and international contact number';
  END IF;

  -- Serialize guest reservations so retries and aggregate abuse bounds are atomic.
  PERFORM pg_advisory_xact_lock(912602101);
  IF EXISTS (SELECT 1 FROM private.guest_checkout_requests WHERE request_id = p_request_id) THEN
    v_existing := public.guest_checkout_status(p_request_id, p_token);
    IF v_existing IS NULL THEN
      RAISE EXCEPTION 'Checkout reference unavailable';
    END IF;
    RETURN v_existing;
  END IF;

  v_phone_hash := sha256(convert_to(p_phone, 'UTF8'));
  IF (SELECT count(*) FROM private.guest_checkout_requests WHERE phone_hash = v_phone_hash AND created_at > now() - interval '1 hour') >= 3
     OR EXISTS (
       SELECT 1 FROM private.guest_checkout_requests g
       JOIN public.commerce_orders o ON o.id = g.order_id
       WHERE g.phone_hash = v_phone_hash
         AND o.state IN ('awaiting_payment', 'payment_processing', 'payment_failed')
         AND o.reservation_expires_at > now()
     )
     OR (
       SELECT count(*) FROM private.guest_checkout_requests g
       JOIN public.commerce_orders o ON o.id = g.order_id
       WHERE o.state IN ('awaiting_payment', 'payment_processing', 'payment_failed')
         AND o.reservation_expires_at > now()
     ) >= 15
     OR (SELECT count(*) FROM private.guest_checkout_requests WHERE created_at > now() - interval '1 hour') >= 60 THEN
    RAISE EXCEPTION 'Guest reservation limit reached. Contact the store or try again later.';
  END IF;

  SELECT *
  INTO v_wh
  FROM public.warehouses w
  WHERE w.id = p_warehouse_id
    AND w.is_active = true
    AND COALESCE(w.is_quarantine, false) = false;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'One or more products are unavailable at this collection warehouse';
  END IF;

  v_quote := private.guest_retail_quote_at_warehouse(p_lines, v_wh.id);
  IF p_expected_total IS DISTINCT FROM (v_quote ->> 'total')::numeric THEN
    RAISE EXCEPTION 'Price changed. Review the refreshed cart before placing the order.';
  END IF;

  SELECT id INTO STRICT v_retail
  FROM public.price_lists
  WHERE code = 'RETAIL' AND is_active AND currency = 'USD';

  -- Separate walk-in retail identity; never bind by phone to an existing account.
  INSERT INTO public.customers (
    display_name, phone_e164, price_list_id, currency, credit_limit,
    marketing_opt_in, sms_receipts, email_receipts, whatsapp_receipts
  )
  VALUES (
    trim(p_name), p_phone, v_retail, 'USD', 0,
    false, false, false, false
  )
  RETURNING id INTO v_cust;

  INSERT INTO public.pos_carts (
    document_number, customer_id, warehouse_id, currency,
    exchange_rate_applied, fulfillment_mode, channel
  )
  VALUES (
    public.next_series_value('CART-'), v_cust, v_wh.id, 'USD',
    1, 'immediate', 'storefront'
  )
  RETURNING id INTO v_cart;

  FOR v_line IN SELECT value FROM jsonb_array_elements(v_quote -> 'lines') LOOP
    SELECT base_uom_id INTO STRICT v_uom
    FROM public.stock_items
    WHERE id = (v_line ->> 'id')::uuid;

    INSERT INTO public.pos_cart_lines (
      cart_id, stock_item_id, uom_id, qty, qty_base,
      unit_price, line_total, is_core_charge, issues_stock
    )
    VALUES (
      v_cart, (v_line ->> 'id')::uuid, v_uom,
      (v_line ->> 'qty')::numeric, (v_line ->> 'qty')::numeric,
      (v_line ->> 'unit_price')::numeric,
      round((v_line ->> 'unit_price')::numeric * (v_line ->> 'qty')::numeric, 2),
      false, true
    )
    RETURNING id INTO v_line_id;

    IF (v_line ->> 'core_charge')::numeric > 0 THEN
      INSERT INTO public.pos_cart_lines (
        cart_id, stock_item_id, parent_line_id, uom_id, qty, qty_base,
        unit_price, line_total, is_core_charge, issues_stock
      )
      VALUES (
        v_cart, (v_line ->> 'id')::uuid, v_line_id, v_uom,
        (v_line ->> 'qty')::numeric, (v_line ->> 'qty')::numeric,
        (v_line ->> 'core_charge')::numeric,
        round((v_line ->> 'core_charge')::numeric * (v_line ->> 'qty')::numeric, 2),
        true, false
      );
    END IF;
  END LOOP;

  v_order := private.prepare_storefront_checkout_for_customer(
    v_cust, v_cart, p_request_id, interval '20 minutes'
  );
  INSERT INTO private.guest_checkout_requests (request_id, token_hash, phone_hash, order_id)
  VALUES (p_request_id, sha256(convert_to(p_token, 'UTF8')), v_phone_hash, v_order);

  RETURN public.guest_checkout_status(p_request_id, p_token);
END;
$$;

REVOKE ALL ON FUNCTION public.checkout_guest_cart_at_warehouse(uuid, text, jsonb, numeric, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.checkout_guest_cart_at_warehouse(uuid, text, jsonb, numeric, text, text, uuid) TO anon;

NOTIFY pgrst, 'reload schema';
