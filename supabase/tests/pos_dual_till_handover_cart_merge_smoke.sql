-- Smoke: dual-currency POS till drawers (USD + ZiG), handover auto clock-in for
-- not-yet-logged-in staff, duplicate cart line merging, and warehouse-scoped popular spares.
DO $$
DECLARE
  v_mgr uuid := gen_random_uuid();
  v_op1 uuid := gen_random_uuid();
  v_op2 uuid := gen_random_uuid();
  v_emp2 uuid;
  v_main uuid;
  v_wh2 uuid;
  v_uom uuid;
  v_list uuid;
  v_std_item uuid;
  v_core_item uuid;
  v_kit_item uuid;
  v_comp_a uuid;
  v_kit_id uuid;
  v_dual jsonb;
  v_usd_till uuid;
  v_zig_till uuid;
  v_group uuid;
  v_listed jsonb;
  v_op_row record;
  v_clock_cnt int;
  v_cart uuid;
  v_line1 uuid;
  v_line2 uuid;
  v_line_cnt int;
  v_qty numeric;
  v_qty_base numeric;
  v_total numeric;
  v_child_qty numeric;
  v_child_total numeric;
  v_close jsonb;
  v_qty_wh2 numeric;
  v_qty_main numeric;
  v_err text;
BEGIN
  SELECT id INTO v_main FROM public.warehouses WHERE code = 'MAIN';
  SELECT id INTO v_wh2 FROM public.warehouses WHERE code = 'WH2';
  IF v_wh2 IS NULL THEN
    INSERT INTO public.warehouses (code, name, role_code, is_active, is_quarantine)
    VALUES ('WH2', 'Warehouse 2 — Storefloor', 'WH2', true, false)
    RETURNING id INTO v_wh2;
  END IF;
  SELECT id INTO v_uom FROM public.uoms WHERE code = 'EA';
  SELECT id INTO v_list FROM public.price_lists WHERE code = 'RETAIL';
  IF v_main IS NULL OR v_uom IS NULL OR v_list IS NULL THEN
    RAISE EXCEPTION 'smoke fail: MAIN warehouse, EA uom, and RETAIL price list required';
  END IF;

  -- Users & employees: manager, op1, and op2 (never signed in, never clocked in).
  INSERT INTO auth.users (id, email) VALUES
    (v_mgr, 'dual-till-mgr@smoke.test'),
    (v_op1, 'dual-till-op1@smoke.test'),
    (v_op2, 'dual-till-op2@smoke.test');
  INSERT INTO public.profiles (id) VALUES (v_mgr), (v_op1), (v_op2) ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.staff_roles (user_id, role) VALUES
    (v_mgr, 'admin'),
    (v_op1, 'sales'),
    (v_op2, 'sales');
  INSERT INTO public.employees (user_id, employee_code, full_name, status)
  VALUES (v_op2, 'EMP-DUAL-OP2', 'Unlogged Cashier', 'active')
  RETURNING id INTO v_emp2;

  -- Items: standard, core-charge, and explode kit + component.
  INSERT INTO public.stock_items (oem_part_number, description, base_uom_id)
  VALUES ('DUAL-STD-01', 'Dual smoke standard part', v_uom)
  ON CONFLICT (oem_part_number) DO UPDATE SET description = EXCLUDED.description
  RETURNING id INTO v_std_item;
  INSERT INTO public.price_list_items (price_list_id, stock_item_id, unit_price, core_charge)
  VALUES (v_list, v_std_item, 15.00, 0)
  ON CONFLICT (price_list_id, stock_item_id) DO UPDATE SET unit_price = 15.00, core_charge = 0;

  INSERT INTO public.stock_items (oem_part_number, description, base_uom_id)
  VALUES ('DUAL-CORE-01', 'Dual smoke core part', v_uom)
  ON CONFLICT (oem_part_number) DO UPDATE SET description = EXCLUDED.description
  RETURNING id INTO v_core_item;
  INSERT INTO public.price_list_items (price_list_id, stock_item_id, unit_price, core_charge)
  VALUES (v_list, v_core_item, 80.00, 20.00)
  ON CONFLICT (price_list_id, stock_item_id) DO UPDATE SET unit_price = 80.00, core_charge = 20.00;

  INSERT INTO public.stock_items (oem_part_number, description, base_uom_id)
  VALUES ('DUAL-COMP-01', 'Dual smoke kit component', v_uom)
  ON CONFLICT (oem_part_number) DO UPDATE SET description = EXCLUDED.description
  RETURNING id INTO v_comp_a;
  INSERT INTO public.price_list_items (price_list_id, stock_item_id, unit_price, core_charge)
  VALUES (v_list, v_comp_a, 10.00, 0)
  ON CONFLICT (price_list_id, stock_item_id) DO UPDATE SET unit_price = 10.00, core_charge = 0;

  INSERT INTO public.stock_items (oem_part_number, description, base_uom_id)
  VALUES ('DUAL-KIT-01', 'Dual smoke explode kit', v_uom)
  ON CONFLICT (oem_part_number) DO UPDATE SET description = EXCLUDED.description
  RETURNING id INTO v_kit_item;
  INSERT INTO public.price_list_items (price_list_id, stock_item_id, unit_price, core_charge)
  VALUES (v_list, v_kit_item, 50.00, 5.00)
  ON CONFLICT (price_list_id, stock_item_id) DO UPDATE SET unit_price = 50.00, core_charge = 5.00;

  DELETE FROM public.item_kit_components WHERE kit_id IN (SELECT id FROM public.item_kits WHERE stock_item_id = v_kit_item);
  DELETE FROM public.item_kits WHERE stock_item_id = v_kit_item;
  v_kit_id := public.create_item_kit(v_kit_item, 'explode');
  PERFORM public.add_kit_component(v_kit_id, v_comp_a, 2, v_uom);

  -- Stock only in WH2 (not MAIN) to exercise warehouse-scoped availability.
  PERFORM public.post_stock_receipt(
    v_wh2,
    'Dual till smoke WH2 seed',
    jsonb_build_array(
      jsonb_build_object('stock_item_id', v_std_item, 'uom_id', v_uom, 'qty', 10, 'unit_cost', 5, 'currency', 'USD', 'valuation_method', 'FIFO'),
      jsonb_build_object('stock_item_id', v_comp_a, 'uom_id', v_uom, 'qty', 10, 'unit_cost', 3, 'currency', 'USD', 'valuation_method', 'FIFO')
    )
  );

  -- Act as op1: open dual USD & ZiG drawers at WH2.
  PERFORM set_config('request.jwt.claim.sub', v_op1::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  v_dual := public.open_pos_dual_till_session(v_wh2, 'dual-smoke-dev', 0, 0);
  IF jsonb_array_length(v_dual) <> 2 THEN
    RAISE EXCEPTION 'smoke fail: expected 2 drawers from open_pos_dual_till_session, got %', jsonb_array_length(v_dual);
  END IF;
  v_usd_till := (v_dual->0->>'id')::uuid;
  v_zig_till := (v_dual->1->>'id')::uuid;
  v_group := (v_dual->0->>'drawer_group_id')::uuid;
  IF v_group IS NULL OR v_group IS DISTINCT FROM (v_dual->1->>'drawer_group_id')::uuid THEN
    RAISE EXCEPTION 'smoke fail: dual drawers must share drawer_group_id';
  END IF;

  v_listed := public.list_my_open_pos_till_sessions('dual-smoke-dev');
  IF jsonb_array_length(v_listed) <> 2 THEN
    RAISE EXCEPTION 'smoke fail: list_my_open_pos_till_sessions expected 2, got %', jsonb_array_length(v_listed);
  END IF;

  -- Duplicate USD till on same device/operator must fail.
  BEGIN
    PERFORM public.open_pos_till_session(v_wh2, 'dual-smoke-dev', 10, 'USD');
    RAISE EXCEPTION 'smoke fail: duplicate USD till was accepted';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err LIKE 'smoke fail:%' THEN RAISE; END IF;
  END;

  -- Handover operators must include unlogged/unclocked op2 with flags false.
  SELECT * INTO v_op_row FROM public.list_pos_handover_operators() WHERE user_id = v_op2;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'smoke fail: unlogged sales employee missing from list_pos_handover_operators';
  END IF;
  IF v_op_row.is_clocked_in IS DISTINCT FROM false OR v_op_row.has_logged_in IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'smoke fail: unexpected op2 flags clocked=% logged=%', v_op_row.is_clocked_in, v_op_row.has_logged_in;
  END IF;

  -- Duplicate cart line merging (standard, core, explode kit).
  v_cart := public.create_pos_cart(v_wh2, NULL, 'USD', 'immediate');
  PERFORM public.attach_pos_cart_till_session(v_cart, v_usd_till);

  v_line1 := public.add_cart_line(v_cart, v_std_item, v_uom, 1);
  v_line2 := public.add_cart_line(v_cart, v_std_item, v_uom, 2);
  IF v_line1 IS DISTINCT FROM v_line2 THEN
    RAISE EXCEPTION 'smoke fail: duplicate standard add created new line % vs %', v_line1, v_line2;
  END IF;
  SELECT count(*)::int, min(qty), min(qty_base), min(line_total)
  INTO v_line_cnt, v_qty, v_qty_base, v_total
  FROM public.pos_cart_lines
  WHERE cart_id = v_cart AND stock_item_id = v_std_item AND parent_line_id IS NULL;
  IF v_line_cnt <> 1 OR v_qty <> 3 OR v_qty_base <> 3 OR v_total <> 45.00 THEN
    RAISE EXCEPTION 'smoke fail: standard merge bad count=% qty=% base=% total=%', v_line_cnt, v_qty, v_qty_base, v_total;
  END IF;

  v_line1 := public.add_cart_line(v_cart, v_core_item, v_uom, 1);
  v_line2 := public.add_cart_line(v_cart, v_core_item, v_uom, 1);
  IF v_line1 IS DISTINCT FROM v_line2 THEN
    RAISE EXCEPTION 'smoke fail: duplicate core add created new line % vs %', v_line1, v_line2;
  END IF;
  SELECT qty, line_total INTO v_child_qty, v_child_total
  FROM public.pos_cart_lines
  WHERE parent_line_id = v_line1 AND is_core_charge = true;
  IF v_child_qty <> 2 OR v_child_total <> 40.00 THEN
    RAISE EXCEPTION 'smoke fail: core child merge bad qty=% total=%', v_child_qty, v_child_total;
  END IF;

  v_line1 := public.add_cart_line(v_cart, v_kit_item, v_uom, 1);
  v_line2 := public.add_cart_line(v_cart, v_kit_item, v_uom, 2);
  IF v_line1 IS DISTINCT FROM v_line2 THEN
    RAISE EXCEPTION 'smoke fail: duplicate kit add created new line % vs %', v_line1, v_line2;
  END IF;
  SELECT qty INTO v_child_qty
  FROM public.pos_cart_lines
  WHERE parent_line_id = v_line1 AND kit_line_kind = 'component' AND stock_item_id = v_comp_a;
  IF v_child_qty <> 6 THEN
    RAISE EXCEPTION 'smoke fail: explode kit component merge expected 6, got %', v_child_qty;
  END IF;

  -- Warehouse-scoped popular spares check (seed invoice as migration owner).
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  INSERT INTO public.sales_invoices (
    doc_type, status, document_number, warehouse_id, currency, exchange_rate_applied, subtotal, total, posted_at
  ) VALUES (
    'invoice', 'posted', 'SMOKE-POP-' || substr(gen_random_uuid()::text, 1, 8), v_wh2, 'USD', 1, 15, 15, now()
  ) RETURNING id INTO v_line2;
  INSERT INTO public.sales_invoice_lines (
    invoice_id, stock_item_id, uom_id, qty, qty_base, unit_price, line_total, is_core_charge
  ) VALUES (v_line2, v_std_item, v_uom, 1, 1, 15, 15, false);

  PERFORM set_config('request.jwt.claim.sub', v_op1::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  SELECT saleable_qty INTO v_qty_wh2
  FROM public.list_pos_popular_spares_at_warehouse(90, 24, v_wh2)
  WHERE stock_item_id = v_std_item;
  SELECT saleable_qty INTO v_qty_main
  FROM public.list_pos_popular_spares_at_warehouse(90, 24, v_main)
  WHERE stock_item_id = v_std_item;
  IF COALESCE(v_qty_wh2, 0) < 10 OR COALESCE(v_qty_main, -1) <> 0 THEN
    RAISE EXCEPTION 'smoke fail: popular spares warehouse scoping wrong wh2=% main=%', v_qty_wh2, v_qty_main;
  END IF;

  -- Act as manager: handover dual drawer to unlogged op2 -> auto clocks in once & moves both drawers.
  PERFORM set_config('request.jwt.claim.sub', v_mgr::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM public.handover_pos_till_session(v_usd_till, v_op2, 'Shift start');

  IF (SELECT count(*) FROM public.pos_till_sessions WHERE id IN (v_usd_till, v_zig_till) AND operator_user_id = v_op2) <> 2 THEN
    RAISE EXCEPTION 'smoke fail: handover did not move both drawers in drawer_group_id';
  END IF;
  SELECT count(*)::int INTO v_clock_cnt FROM public.attendance_events WHERE employee_id = v_emp2 AND event_type = 'clock_in';
  IF v_clock_cnt <> 1 THEN
    RAISE EXCEPTION 'smoke fail: expected 1 auto clock_in event, got %', v_clock_cnt;
  END IF;

  -- Verify op2 can close $0.00 empty drawer cleanly.
  PERFORM set_config('request.jwt.claim.sub', v_op2::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  v_close := public.submit_pos_till_denominated_close(
    v_usd_till,
    jsonb_build_array(jsonb_build_object('denomination', 1, 'quantity', 0)),
    NULL,
    NULL
  );
  IF v_close->>'status' <> 'closed' OR (v_close->>'counted_cash')::numeric <> 0 THEN
    RAISE EXCEPTION 'smoke fail: $0.00 empty drawer close failed: %', v_close;
  END IF;

  -- Hand back ZiG drawer from op2 to mgr (add employee row for mgr first), then back to op2: no duplicate clock_in.
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  INSERT INTO public.employees (user_id, employee_code, full_name, status)
  VALUES (v_mgr, 'EMP-DUAL-MGR', 'Dual Manager', 'active');

  PERFORM set_config('request.jwt.claim.sub', v_mgr::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM public.handover_pos_till_session(v_zig_till, v_mgr, 'Break');
  PERFORM public.handover_pos_till_session(v_zig_till, v_op2, 'Return');
  SELECT count(*)::int INTO v_clock_cnt FROM public.attendance_events WHERE employee_id = v_emp2 AND event_type = 'clock_in';
  IF v_clock_cnt <> 1 THEN
    RAISE EXCEPTION 'smoke fail: already-clocked-in operator got duplicate clock_in (%)', v_clock_cnt;
  END IF;

  RAISE NOTICE 'pos_dual_till_handover_cart_merge_smoke: PASS';
END $$;
