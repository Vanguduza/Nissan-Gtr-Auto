-- Seeded disposable CI database only. All fixture writes roll back.
BEGIN;
CREATE FUNCTION pg_temp.retry_actor(p_uid uuid, p_role text DEFAULT 'authenticated') RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_uid::text, true);
  PERFORM set_config('request.jwt.claim.role', p_role, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p_uid, 'role', p_role)::text, true);
END $$;

DO $$
DECLARE
  v_admin uuid := 'a0000000-0000-4000-8000-000000000001';
  v_user uuid := 'c0000000-0000-4000-8000-0000000000a1';
  v_customer uuid;
  v_wh uuid;
  v_uom uuid;
  v_pl uuid;
  v_item uuid;
  v_cart uuid;
  v_order1 uuid;
  v_order2 uuid;
  v_order3 uuid;
  v_order4 uuid;
  v_order5 uuid;
  v_intent uuid;
  v_ref text;
  v_denied boolean;
BEGIN
  PERFORM pg_temp.retry_actor(v_admin);
  SELECT id INTO STRICT v_wh FROM public.warehouses WHERE code = 'MAIN';
  SELECT id INTO STRICT v_uom FROM public.uoms WHERE code = 'EA';
  SELECT id INTO STRICT v_pl FROM public.price_lists WHERE code = 'RETAIL';
  SELECT id INTO STRICT v_customer FROM public.customers WHERE profile_id = v_user;
  UPDATE public.customers SET sms_receipts = false, email_receipts = false, whatsapp_receipts = false WHERE id = v_customer;

  INSERT INTO public.stock_items(oem_part_number, description, base_uom_id, reorder_point, reorder_qty)
  VALUES('RETRY-CHECKOUT-FIXTURE', 'Retry checkout fixture', v_uom, 0, 1) RETURNING id INTO v_item;
  INSERT INTO public.price_list_items(price_list_id, stock_item_id, unit_price, core_charge)
  VALUES(v_pl, v_item, 25, 0);
  PERFORM public.post_stock_receipt(
    v_wh,
    'Retry checkout fixture',
    jsonb_build_array(jsonb_build_object('stock_item_id', v_item, 'uom_id', v_uom, 'qty', 20, 'unit_cost', 5, 'currency', 'USD', 'valuation_method', 'FIFO'))
  );

  -- Scenario 1: Paynow initiation 'Rejected' clears checkout_order_id and leaves order1 payment_failed;
  -- retrying checkout BEFORE reservation expiry must supersede order1 -> 'cancelled' and succeed.
  PERFORM pg_temp.retry_actor(v_user);
  v_cart := public.create_customer_cart(v_wh, 'USD', 'immediate', 1);
  PERFORM public.add_customer_cart_line(v_cart, v_item, v_uom, 1);
  v_order1 := public.prepare_customer_checkout(v_cart, gen_random_uuid(), '20 minutes');
  v_ref := 'PN-RETRY-REJ-' || v_order1::text;
  v_intent := public.create_customer_paynow_intent(v_order1, 'ecocash', v_ref);
  PERFORM pg_temp.retry_actor(v_admin, 'service_role');
  INSERT INTO public.paynow_provider_sessions(intent_id, state, currency, amount, last_status)
  VALUES(v_intent, 'terminal', 'USD', 25, 'Rejected');
  PERFORM public.mark_paynow_settled(v_ref, 'retry-rej-hash', 'retry-rej-ref', NULL, NULL, NULL, NULL, false, 'Paynow rejected initiation');
  IF NOT EXISTS (SELECT 1 FROM public.commerce_orders WHERE id = v_order1 AND state = 'payment_failed') THEN
    RAISE EXCEPTION 'scenario 1: order1 did not enter payment_failed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pos_carts WHERE id = v_cart AND checkout_order_id IS NOT NULL) THEN
    RAISE EXCEPTION 'scenario 1: failed paynow reservation did not detach checkout_order_id';
  END IF;
  IF private.commerce_order_is_terminal_unpaid(v_order1) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'scenario 1: Rejected paynow order should be terminal unpaid';
  END IF;

  PERFORM pg_temp.retry_actor(v_user);
  v_order2 := public.prepare_customer_checkout(v_cart, gen_random_uuid(), '20 minutes');
  IF v_order2 IS NULL OR v_order2 = v_order1 THEN
    RAISE EXCEPTION 'scenario 1: retry did not create a new order';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.commerce_orders WHERE id = v_order1 AND state = 'cancelled') THEN
    RAISE EXCEPTION 'scenario 1: order1 was not superseded to cancelled';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.commerce_orders WHERE id = v_order2 AND state = 'awaiting_payment') THEN
    RAISE EXCEPTION 'scenario 1: order2 is not awaiting_payment';
  END IF;

  -- Scenario 2: Detached failed order whose reservation TTL expired transitions to 'payment_expired'.
  PERFORM pg_temp.retry_actor(v_user);
  v_cart := public.create_customer_cart(v_wh, 'USD', 'immediate', 1);
  PERFORM public.add_customer_cart_line(v_cart, v_item, v_uom, 1);
  v_order3 := public.prepare_customer_checkout(v_cart, gen_random_uuid(), '20 minutes');
  v_ref := 'PN-RETRY-EXP-' || v_order3::text;
  v_intent := public.create_customer_paynow_intent(v_order3, 'ecocash', v_ref);
  PERFORM pg_temp.retry_actor(v_admin, 'service_role');
  INSERT INTO public.paynow_provider_sessions(intent_id, state, currency, amount, last_status)
  VALUES(v_intent, 'terminal', 'USD', 25, 'Rejected');
  PERFORM public.mark_paynow_settled(v_ref, 'retry-exp-hash', 'retry-exp-ref', NULL, NULL, NULL, NULL, false, 'Paynow rejected initiation');
  UPDATE public.commerce_orders SET reservation_expires_at = now() - interval '1 minute' WHERE id = v_order3;

  PERFORM pg_temp.retry_actor(v_user);
  v_order4 := public.prepare_customer_checkout(v_cart, gen_random_uuid(), '20 minutes');
  IF v_order4 IS NULL OR v_order4 = v_order3 THEN
    RAISE EXCEPTION 'scenario 2: expired retry did not create a new order';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.commerce_orders WHERE id = v_order3 AND state = 'payment_expired') THEN
    RAISE EXCEPTION 'scenario 2: expired order3 was not released to payment_expired';
  END IF;

  -- Scenario 3: Detached order with an in-flight pending Paynow intent MUST block retry.
  PERFORM pg_temp.retry_actor(v_user);
  v_cart := public.create_customer_cart(v_wh, 'USD', 'immediate', 1);
  PERFORM public.add_customer_cart_line(v_cart, v_item, v_uom, 1);
  v_order5 := public.prepare_customer_checkout(v_cart, gen_random_uuid(), '20 minutes');
  v_ref := 'PN-RETRY-PEND-' || v_order5::text;
  v_intent := public.create_customer_paynow_intent(v_order5, 'ecocash', v_ref);
  PERFORM pg_temp.retry_actor(v_admin, 'service_role');
  INSERT INTO public.paynow_provider_sessions(intent_id, state, currency, amount, checkout_url, poll_url)
  VALUES(v_intent, 'ready', 'USD', 25, 'https://www.paynow.co.zw/Payment/ConfirmPayment/1', 'https://www.paynow.co.zw/Interface/CheckPayment/?guid=test');
  UPDATE public.pos_carts SET checkout_order_id = NULL, checkout_locked_at = NULL WHERE id = v_cart;

  PERFORM pg_temp.retry_actor(v_user);
  v_denied := false;
  BEGIN
    PERFORM public.prepare_customer_checkout(v_cart, gen_random_uuid(), '20 minutes');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'a previous payment for this cart is still pending confirmation; review your orders before retrying' THEN
      RAISE;
    END IF;
    v_denied := true;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'scenario 3: retry was allowed while Paynow intent remained pending';
  END IF;

  -- Privilege check: helper must remain private.
  IF has_function_privilege('anon', 'private.commerce_order_is_terminal_unpaid(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.commerce_order_is_terminal_unpaid(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'private.commerce_order_is_terminal_unpaid exposed to client roles';
  END IF;

  RAISE NOTICE 'commerce_retry_after_payment_failure_smoke: PASS';
END $$;
ROLLBACK;
