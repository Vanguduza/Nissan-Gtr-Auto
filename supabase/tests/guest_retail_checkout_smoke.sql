-- Isolated local fixture: no production data, payment providers or messages.
BEGIN;
SELECT gen_random_uuid() AS request_id, gen_random_uuid() AS item_id, gen_random_uuid() AS warehouse_id \gset
INSERT INTO public.warehouses(id,code,name,is_active,is_quarantine) VALUES (:'warehouse_id','GUEST-SMOKE','Guest fixture storefloor',true,false);
INSERT INTO public.stock_items(id,oem_part_number,description,base_uom_id)
VALUES (:'item_id','GUEST-TEST-'||left(:'item_id',20),'Guest smoke filter',(SELECT id FROM public.uoms WHERE code='EA'));
INSERT INTO public.price_list_items(price_list_id,stock_item_id,unit_price,core_charge)
VALUES ((SELECT id FROM public.price_lists WHERE code='RETAIL'),:'item_id',25,5);
INSERT INTO public.stock_levels(stock_item_id,warehouse_id,quantity,unit_cost)
VALUES (:'item_id',:'warehouse_id',10,8);
SELECT jsonb_build_array(jsonb_build_object('id',:'item_id','qty',2)) AS lines \gset
SET LOCAL ROLE anon;
SELECT public.quote_guest_cart(:'lines'::jsonb) AS quote \gset
SELECT set_config('test.guest_lines',:'lines',true),set_config('test.guest_request',:'request_id',true),set_config('test.guest_quote',:'quote',true);
DO $$
BEGIN
 IF current_setting('test.guest_quote')::jsonb ? 'warehouse_id' OR current_setting('test.guest_quote')::jsonb->>'pickup_location' IS DISTINCT FROM 'Guest fixture storefloor' THEN RAISE EXCEPTION 'guest warehouse projection incorrect'; END IF;
 IF (current_setting('test.guest_quote')::jsonb->>'total')::numeric <> 60 THEN RAISE EXCEPTION 'guest quote incorrect'; END IF;
 IF has_table_privilege('anon','public.customers','SELECT') OR has_table_privilege('anon','public.commerce_orders','SELECT') THEN RAISE EXCEPTION 'guest order data exposed'; END IF;
 BEGIN
  PERFORM public.checkout_guest_cart(current_setting('test.guest_request')::uuid,repeat('a',64),current_setting('test.guest_lines')::jsonb,1,'Guest fixture','+263700000001');
  RAISE EXCEPTION 'tampered total accepted';
 EXCEPTION WHEN OTHERS THEN
  IF SQLERRM NOT LIKE 'Price changed.%' THEN RAISE; END IF;
 END;
END $$;
SELECT public.checkout_guest_cart(:'request_id',repeat('a',64),:'lines'::jsonb,60,'Guest fixture','+263700000001') AS receipt \gset
SELECT set_config('test.guest_receipt',:'receipt',true);
DO $$
DECLARE r jsonb:=current_setting('test.guest_receipt')::jsonb;
BEGIN
 IF r->>'pickup_location' IS DISTINCT FROM 'Guest fixture storefloor' THEN RAISE EXCEPTION 'guest pickup location incorrect'; END IF;
 IF r->>'state'<>'awaiting_payment' OR (r->>'total')::numeric<>60 THEN RAISE EXCEPTION 'guest order not reserved'; END IF;
 IF public.checkout_guest_cart(current_setting('test.guest_request')::uuid,repeat('a',64),current_setting('test.guest_lines')::jsonb,60,'Guest fixture','+263700000001') IS DISTINCT FROM r THEN RAISE EXCEPTION 'checkout retry duplicated order'; END IF;
 IF public.guest_checkout_status(current_setting('test.guest_request')::uuid,repeat('b',64)) IS NOT NULL THEN RAISE EXCEPTION 'wrong receipt token accepted'; END IF;
 IF public.guest_checkout_status(current_setting('test.guest_request')::uuid,repeat('a',64)) IS DISTINCT FROM r THEN RAISE EXCEPTION 'receipt recovery failed'; END IF;
 BEGIN
  PERFORM public.checkout_guest_cart(gen_random_uuid(),repeat('b',64),current_setting('test.guest_lines')::jsonb,60,'Guest fixture','+263700000001');
  RAISE EXCEPTION 'second active reservation accepted';
 EXCEPTION WHEN OTHERS THEN
  IF SQLERRM NOT LIKE 'Guest reservation limit reached.%' THEN RAISE; END IF;
 END;
END $$;
RESET ROLE;
DO $$
DECLARE o uuid:=(current_setting('test.guest_receipt')::jsonb->>'order_id')::uuid;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.commerce_orders co JOIN public.customers c ON c.id=co.customer_id WHERE co.id=o AND c.profile_id IS NULL AND c.credit_limit=0 AND NOT c.marketing_opt_in AND co.sales_invoice_id IS NULL AND co.settled_payment_entry_id IS NULL) THEN RAISE EXCEPTION 'guest order identity or payment boundary failed'; END IF;
 IF (SELECT sum(reserved_qty) FROM public.inventory_reservations WHERE commerce_order_id=o AND state='active')<>2 THEN RAISE EXCEPTION 'guest reservation failed'; END IF;
 IF (SELECT count(*) FROM private.guest_checkout_requests WHERE request_id=current_setting('test.guest_request')::uuid)<>1 THEN RAISE EXCEPTION 'guest idempotency failed'; END IF;
 IF has_schema_privilege('anon','private','USAGE') OR has_table_privilege('anon','private.guest_checkout_requests','SELECT') OR has_function_privilege('anon','private.prepare_storefront_checkout_for_customer(uuid,uuid,uuid,interval)','EXECUTE') THEN RAISE EXCEPTION 'private guest scope exposed'; END IF;
 IF has_function_privilege('authenticated','public.checkout_guest_cart(uuid,text,jsonb,numeric,text,text)','EXECUTE') THEN RAISE EXCEPTION 'registered session can bypass checkout'; END IF;
END $$;
-- A guest checkout capability cannot directly create or record payment intents.
DO $$ BEGIN
 IF has_function_privilege('anon','public.claim_guest_paynow_checkout(uuid,text)','EXECUTE')
 OR has_function_privilege('authenticated','public.claim_guest_paynow_checkout(uuid,text)','EXECUTE')
 OR has_function_privilege('anon','public.record_guest_paynow_checkout(uuid,text)','EXECUTE')
 OR has_function_privilege('authenticated','public.record_guest_paynow_checkout(uuid,text)','EXECUTE') THEN RAISE EXCEPTION 'guest payment runtime RPC exposed'; END IF;
END $$;
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.role','service_role',true);
SELECT set_config('request.jwt.claims','{"role":"service_role"}',true);
DO $$
DECLARE r jsonb; request uuid:=current_setting('test.guest_request')::uuid; i uuid;
BEGIN
 BEGIN
  PERFORM public.claim_guest_paynow_checkout(request,repeat('b',64));
  RAISE EXCEPTION 'wrong guest payment token accepted';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'Guest order unavailable' THEN RAISE; END IF;
 END;
 r:=public.claim_guest_paynow_checkout(request,repeat('a',64));
 IF r->>'state'<>'claimed' OR (r->>'amount')::numeric<>60 THEN RAISE EXCEPTION 'guest payment did not use exact server quote'; END IF;
 i:=(r->>'intent_id')::uuid;
 IF public.claim_guest_paynow_checkout(request,repeat('a',64))->>'state'<>'pending_review' THEN RAISE EXCEPTION 'duplicate guest payment claim'; END IF;
 BEGIN
  PERFORM public.record_guest_paynow_checkout(i,'https://paynow.co.zw.attacker.invalid/payment');
  RAISE EXCEPTION 'untrusted payment redirect accepted';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'Invalid payment redirect' THEN RAISE; END IF;
 END;
 IF NOT public.record_guest_paynow_checkout(i,'https://www.paynow.co.zw/Payment/ConfirmPayment/fixture') THEN RAISE EXCEPTION 'redirect not recorded'; END IF;
 IF public.record_guest_paynow_checkout(i,'https://www.paynow.co.zw/Payment/ConfirmPayment/second') THEN RAISE EXCEPTION 'redirect overwritten'; END IF;
 IF public.claim_guest_paynow_checkout(request,repeat('a',64))->>'checkout_url'<>'https://www.paynow.co.zw/Payment/ConfirmPayment/fixture' THEN RAISE EXCEPTION 'stored redirect not reused'; END IF;
 PERFORM set_config('test.guest_intent',i::text,true);
END $$;
RESET ROLE;
DO $$
DECLARE o uuid:=(current_setting('test.guest_receipt')::jsonb->>'order_id')::uuid;
BEGIN
 IF (SELECT count(*) FROM public.paynow_payment_intents WHERE commerce_order_id=o)<>1 THEN RAISE EXCEPTION 'duplicate payment intent'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.commerce_orders WHERE id=o AND state='payment_processing' AND total=60 AND settled_payment_entry_id IS NULL AND sales_invoice_id IS NULL) THEN RAISE EXCEPTION 'unverified payment was settled'; END IF;
END $$;
ROLLBACK;
