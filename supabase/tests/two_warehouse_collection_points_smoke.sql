-- Smoke test: 2-warehouse topology (Shop Stock [MAIN/WH1] & Warehouse 2 (Remote) [WH2]),
-- independent per-warehouse stock visibility, authenticated cart collection-point switching,
-- and guest quote scoping at an explicit collection warehouse.
\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  v_main uuid;
  v_wh2 uuid;
  v_uom uuid;
  v_list uuid;
  v_cust_user uuid := gen_random_uuid();
  v_cust uuid;
  v_cart uuid;
  v_shop_item uuid;
  v_remote_item uuid;
  v_cnt integer;
  v_first_code text;
  v_second_code text;
  v_shop_qty_at_main numeric;
  v_shop_qty_at_wh2 numeric;
  v_remote_qty_at_main numeric;
  v_remote_qty_at_wh2 numeric;
  v_switched uuid;
  v_quote jsonb;
  v_err text;
BEGIN
  -- 1. Verify operational warehouse names, roles, and remote flags.
  SELECT id INTO v_main
  FROM public.warehouses
  WHERE code = 'MAIN'
    AND name = 'Shop Stock'
    AND role_code = 'WH1'
    AND is_remote = false
    AND is_active = true
    AND is_quarantine = false;
  IF v_main IS NULL THEN
    RAISE EXCEPTION 'two-warehouse smoke fail: MAIN must be Shop Stock (WH1, is_remote=false)';
  END IF;

  SELECT id INTO v_wh2
  FROM public.warehouses
  WHERE code = 'WH2'
    AND name = 'Warehouse 2 (Remote)'
    AND role_code = 'WH2'
    AND is_remote = true
    AND is_active = true
    AND is_quarantine = false;
  IF v_wh2 IS NULL THEN
    RAISE EXCEPTION 'two-warehouse smoke fail: WH2 must be Warehouse 2 (Remote) (WH2, is_remote=true)';
  END IF;

  -- 2. Verify public listing returns Shop Stock first, Warehouse 2 (Remote) second, no QUAR.
  SELECT count(*) INTO v_cnt FROM public.list_public_collection_warehouses();
  IF v_cnt < 2 THEN
    RAISE EXCEPTION 'two-warehouse smoke fail: expected >= 2 collection warehouses, got %', v_cnt;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.list_public_collection_warehouses() WHERE code = 'QUAR'
  ) THEN
    RAISE EXCEPTION 'two-warehouse smoke fail: QUAR must not appear in collection warehouses';
  END IF;
  SELECT code INTO v_first_code FROM public.list_public_collection_warehouses() LIMIT 1;
  SELECT code INTO v_second_code FROM public.list_public_collection_warehouses() OFFSET 1 LIMIT 1;
  IF v_first_code <> 'MAIN' OR v_second_code <> 'WH2' THEN
    RAISE EXCEPTION 'two-warehouse smoke fail: expected order MAIN, WH2; got %, %', v_first_code, v_second_code;
  END IF;

  SELECT id INTO STRICT v_uom FROM public.uoms WHERE code = 'EA';
  SELECT id INTO STRICT v_list FROM public.price_lists WHERE code = 'RETAIL' AND is_active AND currency = 'USD';

  -- 3. Seed two independent items: one only in Shop Stock, one only in Warehouse 2 (Remote).
  INSERT INTO public.stock_items (oem_part_number, description, base_uom_id)
  VALUES ('TWO-WH-SHOP-001', 'Shop Stock Test Filter', v_uom)
  RETURNING id INTO v_shop_item;
  INSERT INTO public.stock_items (oem_part_number, description, base_uom_id)
  VALUES ('TWO-WH-REM-001', 'Remote WH2 Test Rotor', v_uom)
  RETURNING id INTO v_remote_item;

  INSERT INTO public.price_list_items (price_list_id, stock_item_id, unit_price, core_charge)
  VALUES (v_list, v_shop_item, 15.00, 0),
         (v_list, v_remote_item, 42.00, 0);

  INSERT INTO public.stock_levels (stock_item_id, warehouse_id, quantity, unit_cost)
  VALUES (v_shop_item, v_main, 7, 8.00),
         (v_remote_item, v_wh2, 5, 22.00);

  -- 4. Verify independent per-warehouse availability RPC.
  SELECT qty_available INTO v_shop_qty_at_main
  FROM public.list_public_item_collection_stock(ARRAY[v_shop_item, v_remote_item])
  WHERE stock_item_id = v_shop_item AND warehouse_id = v_main;
  SELECT qty_available INTO v_shop_qty_at_wh2
  FROM public.list_public_item_collection_stock(ARRAY[v_shop_item, v_remote_item])
  WHERE stock_item_id = v_shop_item AND warehouse_id = v_wh2;
  SELECT qty_available INTO v_remote_qty_at_main
  FROM public.list_public_item_collection_stock(ARRAY[v_shop_item, v_remote_item])
  WHERE stock_item_id = v_remote_item AND warehouse_id = v_main;
  SELECT qty_available INTO v_remote_qty_at_wh2
  FROM public.list_public_item_collection_stock(ARRAY[v_shop_item, v_remote_item])
  WHERE stock_item_id = v_remote_item AND warehouse_id = v_wh2;

  IF v_shop_qty_at_main <> 7 OR v_shop_qty_at_wh2 <> 0 OR v_remote_qty_at_main <> 0 OR v_remote_qty_at_wh2 <> 5 THEN
    RAISE EXCEPTION 'two-warehouse smoke fail: unexpected stock split (shop=%/%, remote=%/%)',
      v_shop_qty_at_main, v_shop_qty_at_wh2, v_remote_qty_at_main, v_remote_qty_at_wh2;
  END IF;

  -- 5. Verify authenticated customer can switch cart collection point.
  INSERT INTO auth.users (id, email) VALUES (v_cust_user, 'two-wh-cust@smoke.test');
  INSERT INTO public.profiles (id) VALUES (v_cust_user) ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.customers (profile_id, display_name, price_list_id, currency)
  VALUES (v_cust_user, 'Two WH Smoke Customer', v_list, 'USD')
  RETURNING id INTO v_cust;

  PERFORM set_config('request.jwt.claim.sub', v_cust_user::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_cust_user, 'role', 'authenticated')::text, true);

  v_cart := public.create_customer_cart(v_main, 'USD'::public.currency_code, 'immediate'::public.fulfillment_mode, 1);
  v_switched := public.set_customer_cart_warehouse(v_cart, v_wh2);
  IF v_switched <> v_wh2 THEN
    RAISE EXCEPTION 'two-warehouse smoke fail: expected switched warehouse WH2, got %', v_switched;
  END IF;
  IF (SELECT warehouse_id FROM public.pos_carts WHERE id = v_cart) <> v_wh2 THEN
    RAISE EXCEPTION 'two-warehouse smoke fail: cart warehouse_id not updated to WH2';
  END IF;
  v_switched := public.set_customer_cart_warehouse(v_cart, v_main);
  IF v_switched <> v_main THEN
    RAISE EXCEPTION 'two-warehouse smoke fail: expected switched warehouse MAIN, got %', v_switched;
  END IF;

  -- 6. Verify guest quote scoped to explicit warehouse.
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'anon', true);
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);

  v_quote := public.quote_guest_cart_at_warehouse(
    jsonb_build_array(jsonb_build_object('id', v_remote_item, 'qty', 1)),
    v_wh2
  );
  IF v_quote ->> 'pickup_location' <> 'Warehouse 2 (Remote)' THEN
    RAISE EXCEPTION 'two-warehouse smoke fail: expected Warehouse 2 (Remote), got %', v_quote ->> 'pickup_location';
  END IF;

  v_err := NULL;
  BEGIN
    PERFORM public.quote_guest_cart_at_warehouse(
      jsonb_build_array(jsonb_build_object('id', v_remote_item, 'qty', 1)),
      v_main
    );
  EXCEPTION WHEN raise_exception THEN
    v_err := SQLERRM;
  END;
  IF v_err IS DISTINCT FROM 'One or more products are unavailable at this collection warehouse' THEN
    RAISE EXCEPTION 'two-warehouse smoke fail: expected unavailable error at MAIN for remote-only item, got %', v_err;
  END IF;

  RAISE NOTICE 'two_warehouse_collection_points_smoke: PASS';
END $$;

ROLLBACK;
