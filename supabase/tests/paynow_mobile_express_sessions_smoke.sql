-- Seeded disposable CI database only. All fixture writes roll back.
BEGIN;
CREATE FUNCTION pg_temp.express_actor(p_uid uuid, p_role text DEFAULT 'authenticated') RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claim.sub', p_uid::text, true);
 PERFORM set_config('request.jwt.claim.role', p_role, true);
 PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p_uid, 'role', p_role)::text, true);
END $$;

DO $$
DECLARE
 a uuid := 'a0000000-0000-4000-8000-000000000001';
 u uuid := 'c0000000-0000-4000-8000-0000000000a1';
 wh uuid; cust uuid; uom uuid; pl uuid; item uuid; till uuid;
 cart_express uuid; order_express uuid; intent_express uuid;
 cart_hosted uuid; order_hosted uuid; intent_hosted uuid;
 trace_expected text;
BEGIN
 PERFORM pg_temp.express_actor(a);
 SELECT id INTO STRICT wh FROM public.warehouses WHERE code = 'MAIN';
 SELECT id INTO STRICT uom FROM public.uoms WHERE code = 'EA';
 SELECT id INTO STRICT pl FROM public.price_lists WHERE code = 'RETAIL';
 SELECT id INTO STRICT cust FROM public.customers WHERE profile_id = u;
 UPDATE public.customers SET sms_receipts = false, email_receipts = false, whatsapp_receipts = false WHERE id = cust;

 INSERT INTO public.stock_items(oem_part_number, description, base_uom_id, reorder_point, reorder_qty)
 VALUES ('EXPRESS-SESSION-FIXTURE', 'Mobile Express session fixture', uom, 0, 1) RETURNING id INTO item;
 INSERT INTO public.price_list_items(price_list_id, stock_item_id, unit_price, core_charge) VALUES (pl, item, 40, 0);
 PERFORM public.post_stock_receipt(wh, 'Express fixture', jsonb_build_array(
   jsonb_build_object('stock_item_id', item, 'uom_id', uom, 'qty', 10, 'unit_cost', 10, 'currency', 'USD', 'valuation_method', 'FIFO')
 ));
 till := public.open_pos_till_session(wh, 'express-session-fixture', 0, 'USD');

 cart_express := public.create_pos_cart(wh, cust, 'USD', 'immediate');
 PERFORM public.add_cart_line(cart_express, item, uom, 1);
 PERFORM public.attach_pos_cart_till_session(cart_express, till);
 order_express := public.prepare_pos_commerce_checkout_v2(cart_express, gen_random_uuid(), '20 minutes', NULL, NULL, NULL);
 intent_express := public.create_pos_paynow_intent(order_express, 'ecocash', 'EXP-MOB-' || order_express::text);
 trace_expected := replace(intent_express::text, '-', '');

 cart_hosted := public.create_pos_cart(wh, cust, 'USD', 'immediate');
 PERFORM public.add_cart_line(cart_hosted, item, uom, 1);
 PERFORM public.attach_pos_cart_till_session(cart_hosted, till);
 order_hosted := public.prepare_pos_commerce_checkout_v2(cart_hosted, gen_random_uuid(), '20 minutes', NULL, NULL, NULL);
 intent_hosted := public.create_pos_paynow_intent(order_hosted, 'ecocash', 'EXP-HOST-' || order_hosted::text);

 PERFORM pg_temp.express_actor(a, 'service_role');

 -- Valid mobile_express initiating -> ready transition without checkout_url
 INSERT INTO public.paynow_provider_sessions(intent_id, state, checkout_mode, merchant_trace, currency, amount)
 VALUES (intent_express, 'initiating', 'mobile_express', trace_expected, 'USD', 40);

 UPDATE public.paynow_provider_sessions
 SET state = 'ready',
     poll_url = 'https://www.paynow.co.zw/interface/checkpayment/?guid=fixture',
     mobile_instructions = 'Approve USSD prompt on handset'
 WHERE intent_id = intent_express;

 -- Negative check: mobile_express cannot carry a hosted checkout_url
 BEGIN
   UPDATE public.paynow_provider_sessions
   SET checkout_url = 'https://www.paynow.co.zw/Payment/ConfirmPayment/fixture'
   WHERE intent_id = intent_express;
   RAISE EXCEPTION 'mobile_express erroneously accepted checkout_url';
 EXCEPTION WHEN check_violation THEN NULL;
 END;

 -- Negative check: hosted mode cannot become ready without checkout_url
 BEGIN
   INSERT INTO public.paynow_provider_sessions(intent_id, state, checkout_mode, currency, amount, poll_url)
   VALUES (intent_hosted, 'ready', 'hosted', 'USD', 40, 'https://www.paynow.co.zw/interface/checkpayment/?guid=hosted');
   RAISE EXCEPTION 'hosted erroneously became ready without checkout_url';
 EXCEPTION WHEN check_violation THEN NULL;
 END;

 -- Negative check: mobile_express rejects mismatched merchant_trace
 BEGIN
   INSERT INTO public.paynow_provider_sessions(intent_id, state, checkout_mode, merchant_trace, currency, amount)
   VALUES (intent_hosted, 'initiating', 'mobile_express', repeat('0', 32), 'USD', 40);
   RAISE EXCEPTION 'mobile_express erroneously accepted wrong merchant_trace';
 EXCEPTION WHEN check_violation THEN NULL;
 END;

 -- RLS and client privilege denial remain intact
 IF has_table_privilege('anon', 'public.paynow_provider_sessions', 'SELECT')
    OR has_table_privilege('authenticated', 'public.paynow_provider_sessions', 'SELECT') THEN
   RAISE EXCEPTION 'paynow_provider_sessions exposed to non-service roles';
 END IF;

 RAISE NOTICE 'paynow_mobile_express_sessions_smoke: PASS';
END $$;
ROLLBACK;
