-- Seeded disposable CI database only. All fixture writes roll back.
BEGIN;
CREATE FUNCTION pg_temp.expiry_actor(p_uid uuid,p_role text DEFAULT 'authenticated') RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claim.sub',p_uid::text,true);
 PERFORM set_config('request.jwt.claim.role',p_role,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',p_uid,'role',p_role)::text,true);
END $$;
CREATE FUNCTION pg_temp.expiry_order(p_wh uuid,p_customer uuid,p_uom uuid,p_item uuid,p_till uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE c uuid;
BEGIN
 c:=public.create_pos_cart(p_wh,p_customer,'USD','immediate');
 PERFORM public.add_cart_line(c,p_item,p_uom,1);
 PERFORM public.attach_pos_cart_till_session(c,p_till);
 RETURN public.prepare_pos_commerce_checkout_v2(c,gen_random_uuid(),'20 minutes',NULL,NULL,NULL);
END $$;
CREATE FUNCTION pg_temp.age_checkout(p_order uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 UPDATE public.commerce_orders SET reservation_expires_at=now()-interval '1 minute' WHERE id=p_order;
 UPDATE public.inventory_reservations SET expires_at=now()-interval '1 minute' WHERE commerce_order_id=p_order AND state='active';
END $$;
DO $$
DECLARE
 a uuid:='a0000000-0000-4000-8000-000000000001';
 u uuid:='c0000000-0000-4000-8000-0000000000a1';
 wh uuid; cust uuid; uom uuid; pl uuid; item uuid; till uuid;
 abandoned uuid; pending uuid; cancelled uuid; split_order uuid; paid uuid; fresh uuid; uncertain uuid; missing uuid;
 i_pending uuid; i_cancelled uuid; i_uncertain uuid; i_paid uuid; ref_pending text; ref_paid text; pe uuid; n integer;
BEGIN
 PERFORM pg_temp.expiry_actor(a);
 SELECT id INTO STRICT wh FROM public.warehouses WHERE code='MAIN';
 SELECT id INTO STRICT uom FROM public.uoms WHERE code='EA';
 SELECT id INTO STRICT pl FROM public.price_lists WHERE code='RETAIL';
 SELECT id INTO STRICT cust FROM public.customers WHERE profile_id=u;
 UPDATE public.customers SET sms_receipts=false,email_receipts=false,whatsapp_receipts=false WHERE id=cust;
 INSERT INTO public.stock_items(oem_part_number,description,base_uom_id,reorder_point,reorder_qty)
 VALUES('EXPIRY-GUARD-FIXTURE','Expiry guard fixture',uom,0,1) RETURNING id INTO item;
 INSERT INTO public.price_list_items(price_list_id,stock_item_id,unit_price,core_charge) VALUES(pl,item,40,0);
 PERFORM public.post_stock_receipt(wh,'Expiry fixture',jsonb_build_array(jsonb_build_object('stock_item_id',item,'uom_id',uom,'qty',40,'unit_cost',10,'currency','USD','valuation_method','FIFO')));
 till:=public.open_pos_till_session(wh,'expiry-guard-fixture',0,'USD');
 abandoned:=pg_temp.expiry_order(wh,cust,uom,item,till);
 pending:=pg_temp.expiry_order(wh,cust,uom,item,till);
 ref_pending:='EXP-PENDING-'||pending::text;
 i_pending:=public.create_pos_paynow_intent(pending,'ecocash',ref_pending);
 cancelled:=pg_temp.expiry_order(wh,cust,uom,item,till);
 i_cancelled:=public.create_pos_paynow_intent(cancelled,'ecocash','EXP-CANCELLED-'||cancelled::text);
 UPDATE public.paynow_payment_intents SET status='cancelled' WHERE id=i_cancelled;
 uncertain:=pg_temp.expiry_order(wh,cust,uom,item,till);
 i_uncertain:=public.create_pos_paynow_intent(uncertain,'ecocash','EXP-UNCERTAIN-'||uncertain::text);
 UPDATE public.paynow_payment_intents SET status='cancelled' WHERE id=i_uncertain;
 INSERT INTO public.paynow_provider_sessions(intent_id,state,currency,amount) VALUES(i_uncertain,'uncertain','USD',40);
 missing:=pg_temp.expiry_order(wh,cust,uom,item,till);
 UPDATE public.commerce_orders SET state='payment_processing' WHERE id=missing;
 split_order:=pg_temp.expiry_order(wh,cust,uom,item,till);
 PERFORM public.start_pos_split_payment(split_order);
 fresh:=pg_temp.expiry_order(wh,cust,uom,item,till);
 paid:=pg_temp.expiry_order(wh,cust,uom,item,till);
 ref_paid:='EXP-PAID-'||paid::text;
 i_paid:=public.create_pos_paynow_intent(paid,'ecocash',ref_paid);
 PERFORM pg_temp.expiry_actor(a,'service_role');
 pe:=public.mark_paynow_settled(ref_paid,'expiry-paid-hash','expiry-paid-provider',NULL);
 IF pe IS NULL THEN RAISE EXCEPTION 'paid fixture was not settled'; END IF;
 PERFORM pg_temp.age_checkout(abandoned);
 PERFORM pg_temp.age_checkout(pending);
 PERFORM pg_temp.age_checkout(cancelled);
 PERFORM pg_temp.age_checkout(uncertain);
 PERFORM pg_temp.age_checkout(missing);
 PERFORM pg_temp.age_checkout(split_order);
 PERFORM pg_temp.age_checkout(paid);
 n:=private.expire_commerce_checkouts_internal();
 IF n<2 THEN RAISE EXCEPTION 'expected at least two safe expirations, got %',n; END IF;
 IF (SELECT count(*) FROM public.commerce_orders WHERE id IN(abandoned,cancelled) AND state='payment_expired')<>2 THEN RAISE EXCEPTION 'safe unpaid orders not expired'; END IF;
 IF EXISTS(SELECT 1 FROM public.inventory_reservations WHERE commerce_order_id IN(abandoned,cancelled) AND state='active') THEN RAISE EXCEPTION 'safe expired reservations remain active'; END IF;
 IF EXISTS(SELECT 1 FROM public.commerce_orders WHERE id IN(pending,uncertain,missing,split_order,fresh) AND state='payment_expired') THEN RAISE EXCEPTION 'unresolved or unexpired order was expired'; END IF;
 IF (SELECT count(DISTINCT commerce_order_id) FROM public.inventory_reservations WHERE commerce_order_id IN(pending,uncertain,missing,split_order,fresh) AND state='active')<>5 THEN RAISE EXCEPTION 'unresolved or fresh reservation rows not preserved'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.commerce_orders WHERE id=paid AND state='paid' AND settled_payment_entry_id=pe) THEN RAISE EXCEPTION 'settled order was altered'; END IF;
 UPDATE public.paynow_provider_sessions SET state='terminal',last_status='Paid' WHERE intent_id=i_uncertain;
 IF private.expire_commerce_checkouts_internal()<>0 THEN RAISE EXCEPTION 'expiry sweep was not idempotent'; END IF;
 IF (SELECT state FROM public.commerce_orders WHERE id=uncertain)='payment_expired' THEN RAISE EXCEPTION 'contradictory paid provider evidence was ignored'; END IF;
 -- A genuine late success is not silently discarded or finalized against expired stock.
 pe:=public.mark_paynow_settled(ref_pending,'expiry-late-hash','expiry-late-provider',NULL);
 IF pe IS NULL OR NOT EXISTS(SELECT 1 FROM public.commerce_orders WHERE id=pending AND state='allocation_pending' AND settled_payment_entry_id=pe) THEN RAISE EXCEPTION 'late payment was not preserved for finance repair'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.payment_entries WHERE id=pe AND status='posted') THEN RAISE EXCEPTION 'late funds were not posted'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.commerce_payment_exceptions WHERE commerce_order_id=pending AND exception_code='PAID_ORDER_FINALIZATION_FAILED' AND payment_entry_id=pe) THEN RAISE EXCEPTION 'late payment exception missing'; END IF;
 PERFORM private.expire_commerce_checkouts_internal();
 IF NOT EXISTS(SELECT 1 FROM public.commerce_orders WHERE id=pending AND state='allocation_pending' AND settled_payment_entry_id=pe) THEN RAISE EXCEPTION 'expiry changed late paid order'; END IF;
 IF has_function_privilege('anon','private.expire_commerce_checkouts_internal()','EXECUTE') OR has_function_privilege('authenticated','private.expire_commerce_checkouts_internal()','EXECUTE') THEN RAISE EXCEPTION 'expiry worker callable by client'; END IF;
 RAISE NOTICE 'commerce_expiry_provider_guard_smoke: PASS';
END $$;
ROLLBACK;
