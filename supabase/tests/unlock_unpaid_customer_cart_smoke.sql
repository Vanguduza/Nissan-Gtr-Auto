-- Seeded disposable CI database only. All fixture writes roll back.
BEGIN;
CREATE FUNCTION pg_temp.unlock_actor(p_uid uuid, p_role text DEFAULT 'authenticated') RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_uid::text, true);
  PERFORM set_config('request.jwt.claim.role', p_role, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p_uid, 'role', p_role)::text, true);
END $$;

DO $$
DECLARE
  v_admin uuid := 'a0000000-0000-4000-8000-000000000001';
  v_user uuid := 'c0000000-0000-4000-8000-0000000000a1';
  v_peer uuid := 'c0000000-0000-4000-8000-0000000000b2';
  v_customer uuid;
  v_wh uuid;
  v_uom uuid;
  v_pl uuid;
  v_item uuid;
  v_cart uuid;
  v_line uuid;
  v_order1 uuid;
  v_order2 uuid;
  v_intent uuid;
  v_ref text;
  v_res jsonb;
  v_denied boolean;
BEGIN
  PERFORM pg_temp.unlock_actor(v_admin);
  SELECT id INTO STRICT v_wh FROM public.warehouses WHERE code = 'MAIN';
  SELECT id INTO STRICT v_uom FROM public.uoms WHERE code = 'EA';
  SELECT id INTO STRICT v_pl FROM public.price_lists WHERE code = 'RETAIL';
  SELECT id INTO STRICT v_customer FROM public.customers WHERE profile_id = v_user;
  UPDATE public.customers SET sms_receipts = false, email_receipts = false, whatsapp_receipts = false WHERE id = v_customer;

  INSERT INTO public.stock_items(oem_part_number, description, base_uom_id, reorder_point, reorder_qty)
  VALUES('UNLOCK-CART-FIXTURE', 'Unlock cart fixture', v_uom, 0, 1) RETURNING id INTO v_item;
  INSERT INTO public.price_list_items(price_list_id, stock_item_id, unit_price, core_charge)
  VALUES(v_pl, v_item, 30, 0);
  PERFORM public.post_stock_receipt(
    v_wh,
    'Unlock cart fixture',
    jsonb_build_array(jsonb_build_object('stock_item_id', v_item, 'uom_id', v_uom, 'qty', 20, 'unit_cost', 5, 'currency', 'USD', 'valuation_method', 'FIFO'))
  );

  -- Scenario 1: Uninitiated checkout order unlocks automatically on cart line edit & remove.
  PERFORM pg_temp.unlock_actor(v_user);
  v_cart := public.create_customer_cart(v_wh, 'USD', 'immediate', 1);
  v_line := public.add_customer_cart_line(v_cart, v_item, v_uom, 1);
  v_order1 := public.prepare_customer_checkout(v_cart, gen_random_uuid(), '20 minutes');
  IF NOT EXISTS (SELECT 1 FROM public.pos_carts WHERE id = v_cart AND checkout_order_id = v_order1 AND checkout_locked_at IS NOT NULL) THEN
    RAISE EXCEPTION 'scenario 1: checkout did not lock cart';
  END IF;

  PERFORM public.set_customer_cart_line_qty(v_line, 2);
  IF NOT EXISTS (SELECT 1 FROM public.pos_carts WHERE id = v_cart AND checkout_order_id IS NULL AND checkout_locked_at IS NULL) THEN
    RAISE EXCEPTION 'scenario 1: editing line did not unlock cart';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.commerce_orders WHERE id = v_order1 AND state = 'cancelled') THEN
    RAISE EXCEPTION 'scenario 1: uninitiated order was not cancelled';
  END IF;
  IF EXISTS (SELECT 1 FROM public.inventory_reservations WHERE commerce_order_id = v_order1 AND state = 'active') THEN
    RAISE EXCEPTION 'scenario 1: reservation remained active after unlock';
  END IF;
  IF (SELECT qty FROM public.pos_cart_lines WHERE id = v_line) <> 2 THEN
    RAISE EXCEPTION 'scenario 1: cart line qty did not update to 2';
  END IF;

  -- Scenario 2: Order with a pending Paynow intent + ready provider session refuses unlock/edit
  -- until the Edge layer checks and cancels the provider session; peer cannot cancel either.
  v_order2 := public.prepare_customer_checkout(v_cart, gen_random_uuid(), '20 minutes');
  v_ref := 'PN-UNLOCK-GUARD-' || v_order2::text;
  v_intent := public.create_customer_paynow_intent(v_order2, 'ecocash', v_ref);
  PERFORM pg_temp.unlock_actor(v_admin, 'service_role');
  INSERT INTO public.paynow_provider_sessions(intent_id, state, currency, amount, checkout_url, poll_url)
  VALUES(v_intent, 'ready', 'USD', 60, 'https://www.paynow.co.zw/Payment/ConfirmPayment/2', 'https://www.paynow.co.zw/Interface/CheckPayment/?guid=unlock-test');

  PERFORM pg_temp.unlock_actor(v_user);
  v_res := public.cancel_customer_commerce_order(v_order2);
  IF COALESCE((v_res->>'ok')::boolean, true) OR v_res->>'state' <> 'provider_check_required' THEN
    RAISE EXCEPTION 'scenario 2: expected provider_check_required, got %', v_res;
  END IF;

  v_denied := false;
  BEGIN
    PERFORM public.set_customer_cart_line_qty(v_line, 0);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'not authorized for this open storefront cart' THEN
      RAISE;
    END IF;
    v_denied := true;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'scenario 2: cart line was edited while Paynow session remained ready';
  END IF;

  -- Peer customer cannot cancel another customer's order.
  PERFORM pg_temp.unlock_actor(v_peer);
  v_denied := false;
  BEGIN
    PERFORM public.cancel_customer_commerce_order(v_order2);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'commerce order not found' THEN
      RAISE;
    END IF;
    v_denied := true;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'scenario 2: peer customer was allowed to cancel order2';
  END IF;

  -- Once provider session is terminal/Cancelled and intent failed, owner can cancel and delete line.
  PERFORM pg_temp.unlock_actor(v_admin, 'service_role');
  UPDATE public.paynow_provider_sessions SET state = 'terminal', last_status = 'Cancelled' WHERE intent_id = v_intent;
  PERFORM public.mark_paynow_settled(v_ref, 'unlock-cancel-hash', 'unlock-cancel-ref', NULL, NULL, NULL, NULL, false, 'Cancelled by customer');

  PERFORM pg_temp.unlock_actor(v_user);
  v_res := public.cancel_customer_commerce_order(v_order2);
  IF COALESCE((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'scenario 2: cancel failed after provider session closed: %', v_res;
  END IF;
  PERFORM public.set_customer_cart_line_qty(v_line, 0);
  IF EXISTS (SELECT 1 FROM public.pos_cart_lines WHERE id = v_line) THEN
    RAISE EXCEPTION 'scenario 2: line was not removed after unlock';
  END IF;

  -- Privilege checks.
  IF has_function_privilege('anon', 'public.cancel_customer_commerce_order(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'cancel_customer_commerce_order exposed to anon';
  END IF;
  IF has_function_privilege('anon', 'private.unlock_storefront_cart_if_unpaid(uuid, uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.unlock_storefront_cart_if_unpaid(uuid, uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'private.unlock_storefront_cart_if_unpaid exposed to client roles';
  END IF;

  RAISE NOTICE 'unlock_unpaid_customer_cart_smoke: PASS';
END $$;
ROLLBACK;
