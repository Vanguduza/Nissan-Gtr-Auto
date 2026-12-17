-- Synthetic seeded LOCAL database only: Paynow partial balances, FX and split legs.
BEGIN;
CREATE FUNCTION pg_temp.paynow_actor(p_uid uuid,p_role text DEFAULT 'authenticated') RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claim.sub',p_uid::text,true);
 PERFORM set_config('request.jwt.claim.role',p_role,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',p_uid,'role',p_role)::text,true);
END $$;
DO $$
DECLARE
 v_admin uuid:='a0000000-0000-4000-8000-000000000001';
 v_user uuid:='c0000000-0000-4000-8000-0000000000a1';
 v_customer uuid; v_wh uuid; v_uom uuid; v_list uuid; v_item uuid; v_cart uuid; v_invoice uuid;
 v_first uuid; v_second uuid; v_payment uuid; v_order uuid; v_session uuid; v_leg uuid; v_result jsonb;
 v_ref text; v_denied boolean; v_till uuid; v_art uuid; v_url text; v_outbox uuid; v_hash text:=repeat('a',64); v_path text;
BEGIN
 PERFORM pg_temp.paynow_actor(v_admin);
 SELECT id INTO STRICT v_wh FROM public.warehouses WHERE code='MAIN';
 SELECT id INTO STRICT v_uom FROM public.uoms WHERE code='EA';
 SELECT id INTO STRICT v_list FROM public.price_lists WHERE code='RETAIL';
 SELECT id INTO STRICT v_customer FROM public.customers WHERE profile_id=v_user;
 -- These are local, rollback-only fixtures, never production contacts.
 UPDATE public.customers SET sms_receipts=false,email_receipts=false,whatsapp_receipts=false WHERE id=v_customer;
 INSERT INTO public.stock_items(oem_part_number,description,base_uom_id,reorder_point,reorder_qty)
 VALUES('PAYNOW-PARTIAL-FIXTURE','Paynow partial fixture',v_uom,0,1) RETURNING id INTO v_item;
 INSERT INTO public.price_list_items(price_list_id,stock_item_id,unit_price,core_charge) VALUES(v_list,v_item,40,0);
 PERFORM public.post_stock_receipt(v_wh,'Paynow fixture',jsonb_build_array(jsonb_build_object('stock_item_id',v_item,'uom_id',v_uom,'qty',10,'unit_cost',10,'currency','USD','valuation_method','FIFO')));
 PERFORM public.set_zig_exchange_rate(25,current_date,'synthetic acceptance only');
 v_cart:=public.create_pos_cart(v_wh,v_customer,'USD','immediate');
 PERFORM public.add_cart_line(v_cart,v_item,v_uom,1);
 v_invoice:=public.checkout_pos_cart(v_cart);
 PERFORM pg_temp.paynow_actor(v_user);
 v_first:=public.create_customer_paynow_intent(v_invoice,'ecocash','PN-PART-ONE',15);
 IF public.create_customer_paynow_intent(v_invoice,'ecocash','PN-PART-RETRY',15) IS DISTINCT FROM v_first THEN RAISE EXCEPTION 'retry did not reuse partial intent'; END IF;
 v_denied:=false;
 BEGIN PERFORM public.create_customer_paynow_intent(v_invoice,'ecocash','PN-OVER',30);
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'Paynow amount exceeds available invoice balance' THEN RAISE; END IF; v_denied:=true; END;
 IF NOT v_denied THEN RAISE EXCEPTION 'overlapping partial intent was accepted'; END IF;
 v_denied:=false;
 BEGIN PERFORM public.create_customer_paynow_intent(v_invoice,'ecocash','PN-BAD-FX',10,'ZIG',1,25);
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'Paynow settlement amount mismatch' THEN RAISE; END IF; v_denied:=true; END;
 IF NOT v_denied THEN RAISE EXCEPTION 'underpriced FX intent was accepted'; END IF;
 v_second:=public.create_customer_paynow_intent(v_invoice,'ecocash','PN-PART-TWO',25,'ZIG',625,25);
 PERFORM pg_temp.paynow_actor(v_admin,'service_role');
 v_payment:=public.mark_paynow_settled('PN-PART-ONE','paynow-part-one-hash','provider-one',NULL);
 IF public.mark_paynow_settled('PN-PART-ONE','paynow-part-one-retry','provider-one',NULL) IS DISTINCT FROM v_payment THEN RAISE EXCEPTION 'duplicate payment posted'; END IF;
 IF (SELECT amount_paid FROM public.sales_invoices WHERE id=v_invoice)<>15 THEN RAISE EXCEPTION 'first part did not preserve balance'; END IF;
 PERFORM pg_temp.paynow_actor(v_user);
 SET LOCAL ROLE authenticated;
 v_result:=public.get_customer_order(v_invoice);
 IF (v_result->>'invoice_id')::uuid IS DISTINCT FROM v_invoice
 OR v_result->>'doc_type' IS DISTINCT FROM 'invoice'
 OR v_result->>'currency' IS DISTINCT FROM 'USD'
 OR (v_result->>'total')::numeric IS DISTINCT FROM 40
 OR (v_result->>'amount_paid')::numeric IS DISTINCT FROM 15
 OR (v_result->>'amount_open')::numeric IS DISTINCT FROM 25
 THEN RAISE EXCEPTION 'customer payment projection did not reflect partial settlement'; END IF;
 RESET ROLE;
 PERFORM pg_temp.paynow_actor(v_admin,'service_role');
 v_payment:=public.mark_paynow_settled('PN-PART-TWO','paynow-part-two-hash','provider-two',NULL);
 IF (SELECT amount_paid FROM public.sales_invoices WHERE id=v_invoice)<>40 THEN RAISE EXCEPTION 'second part did not clear balance'; END IF;
 PERFORM pg_temp.paynow_actor(v_user);
 SET LOCAL ROLE authenticated;
 v_result:=public.get_customer_order(v_invoice);
 IF (v_result->>'invoice_id')::uuid IS DISTINCT FROM v_invoice
 OR v_result->>'currency' IS DISTINCT FROM 'USD'
 OR (v_result->>'total')::numeric IS DISTINCT FROM 40
 OR (v_result->>'amount_paid')::numeric IS DISTINCT FROM 40
 OR (v_result->>'amount_open')::numeric IS DISTINCT FROM 0
 THEN RAISE EXCEPTION 'customer payment projection did not reflect completed settlement'; END IF;
 RESET ROLE;
 PERFORM pg_temp.paynow_actor(v_admin,'service_role');
 IF NOT EXISTS(SELECT 1 FROM public.payment_entries WHERE id=v_payment AND amount=25 AND currency='USD' AND settlement_currency='ZIG' AND settlement_amount=625) THEN RAISE EXCEPTION 'settlement currency/amount was not retained'; END IF;
 -- The PDF pipeline must work even with every delivery channel opted out.
 IF NOT EXISTS(SELECT 1 FROM public.list_receipt_documents_needing_pdf(100) d WHERE d.document_id=v_invoice) THEN RAISE EXCEPTION 'opted-out invoice missing from PDF queue'; END IF;
 IF EXISTS(SELECT 1 FROM public.customer_receipt_outbox WHERE document_id=v_invoice) THEN RAISE EXCEPTION 'customer opt-out ignored'; END IF;
 v_path:=v_invoice::text||'/'||v_hash||'.pdf';
 v_denied:=false;
 BEGIN PERFORM public.mark_receipt_pdf_ready_v2(v_invoice,v_path,15,100,v_hash);
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'Receipt balance changed during rendering' THEN RAISE; END IF; v_denied:=true; END;
 IF NOT v_denied THEN RAISE EXCEPTION 'stale receipt balance registered'; END IF;
 v_art:=public.mark_receipt_pdf_ready_v2(v_invoice,v_path,40,100,v_hash);
 SELECT download_url INTO STRICT v_url FROM public.receipt_pdf_artifacts WHERE id=v_art;
 IF EXISTS(SELECT 1 FROM public.list_receipt_documents_needing_pdf(100) d WHERE d.document_id=v_invoice) THEN RAISE EXCEPTION 'completed PDF not removed from queue'; END IF;
 IF public.mark_receipt_pdf_ready_v2(v_invoice,v_path,40,100,v_hash)<>v_art OR (SELECT download_url FROM public.receipt_pdf_artifacts WHERE id=v_art)<>v_url THEN RAISE EXCEPTION 'receipt registration rotated issued link'; END IF;
 -- Exercise channel claims using a synthetic, non-deliverable email row only.
 INSERT INTO public.customer_receipt_outbox(document_type,document_id,channel,recipient,summary_body,pdf_storage_path,download_url,receipt_pdf_artifact_id)
 VALUES('sales_invoice',v_invoice,'email','fixture@example.invalid','fixture only',v_path,v_url,v_art) RETURNING id INTO v_outbox;
 IF EXISTS(SELECT 1 FROM public.claim_receipt_outbox_batch_v2(100,false,false,false)) THEN RAISE EXCEPTION 'unconfigured channel claimed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.claim_receipt_outbox_batch_v2(100,false,true,false) o WHERE o.id=v_outbox AND o.attempt_count=1) THEN RAISE EXCEPTION 'configured receipt not claimed'; END IF;
 IF public.finish_receipt_outbox_attempt(v_outbox,2,'submitted','fixture-provider',NULL) THEN RAISE EXCEPTION 'wrong receipt attempt accepted'; END IF;
 IF NOT public.finish_receipt_outbox_attempt(v_outbox,1,'uncertain',NULL,'fixture timeout') THEN RAISE EXCEPTION 'uncertain receipt not persisted'; END IF;
 IF EXISTS(SELECT 1 FROM public.claim_receipt_outbox_batch_v2(100,false,true,false) o WHERE o.id=v_outbox) THEN RAISE EXCEPTION 'uncertain receipt reclaimed'; END IF;
 IF has_function_privilege('authenticated','public.finish_receipt_outbox_attempt(uuid,integer,text,text,text)','EXECUTE') THEN RAISE EXCEPTION 'unprivileged receipt completion'; END IF;

 -- Counter sale: a real Paynow leg plus a cash leg completes exactly once.
 PERFORM pg_temp.paynow_actor(v_admin);
 v_cart:=public.create_pos_cart(v_wh,v_customer,'USD','immediate');
 PERFORM public.add_cart_line(v_cart,v_item,v_uom,1);
 v_till:=public.open_pos_till_session(v_wh,'paynow-smoke-counter',0,'USD');
 PERFORM public.attach_pos_cart_till_session(v_cart,v_till);
 v_order:=public.prepare_pos_commerce_checkout_v2(v_cart,gen_random_uuid(),'20 minutes',NULL,NULL,NULL);
 v_result:=public.start_pos_split_payment(v_order);
 SELECT id INTO STRICT v_session FROM public.pos_split_payment_sessions WHERE commerce_order_id=v_order;
 v_result:=public.add_pos_split_payment_leg(v_session,'paynow',15,gen_random_uuid(),NULL);
 v_leg:=(v_result->>'leg_id')::uuid;
 v_ref:='PN-TEST-SPLIT-'||v_leg::text;
 v_first:=public.create_pos_split_paynow_intent(v_leg,'ecocash',v_ref);
 IF public.create_pos_split_paynow_intent(v_leg,'ecocash',v_ref) IS DISTINCT FROM v_first THEN RAISE EXCEPTION 'split retry duplicated intent'; END IF;
 PERFORM pg_temp.paynow_actor(v_admin,'service_role');
 v_payment:=public.mark_paynow_settled(v_ref,'paynow-split-hash','provider-split',NULL);
 IF NOT EXISTS(SELECT 1 FROM public.pos_split_payment_legs WHERE id=v_leg AND status='captured') THEN RAISE EXCEPTION 'split payment did not capture'; END IF;
 PERFORM pg_temp.paynow_actor(v_admin);
 v_result:=public.add_pos_split_payment_leg(v_session,'cash',25,gen_random_uuid(),NULL);
 IF NOT EXISTS(SELECT 1 FROM public.pos_split_payment_sessions WHERE id=v_session AND status='settled' AND final_invoice_id IS NOT NULL) THEN RAISE EXCEPTION 'combined payment did not finalize'; END IF;
 -- POS full-order and split-leg ZiG settlement support (single non-overloaded RPCs, FX validation, settled payment_entries).
 IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='create_pos_paynow_intent')<>1
    OR (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='create_pos_split_paynow_intent')<>1 THEN
  RAISE EXCEPTION 'POS Paynow RPC must have a single non-overloaded signature';
 END IF;
 IF has_function_privilege('anon','public.create_pos_paynow_intent(uuid,public.paynow_method,text,jsonb,public.currency_code,numeric,numeric)','EXECUTE')
    OR has_function_privilege('anon','public.create_pos_split_paynow_intent(uuid,public.paynow_method,text,jsonb,public.currency_code,numeric,numeric)','EXECUTE') THEN
  RAISE EXCEPTION 'anon must not execute POS Paynow intent RPCs';
 END IF;
 v_cart:=public.create_pos_cart(v_wh,v_customer,'USD','immediate');
 PERFORM public.add_cart_line(v_cart,v_item,v_uom,1);
 PERFORM public.attach_pos_cart_till_session(v_cart,v_till);
 v_order:=public.prepare_pos_commerce_checkout_v2(v_cart,gen_random_uuid(),'20 minutes',NULL,NULL,NULL);
 v_denied:=false;
 BEGIN PERFORM public.create_pos_paynow_intent(v_order,'ecocash','PN-POS-BAD-FX-'||v_order::text,'{}'::jsonb,'ZIG',1,25);
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'Paynow settlement amount mismatch' THEN RAISE; END IF; v_denied:=true; END;
 IF NOT v_denied THEN RAISE EXCEPTION 'POS full-order underpriced ZiG intent was accepted'; END IF;
 v_ref:='PN-POS-ZIG-'||v_order::text;
 v_first:=public.create_pos_paynow_intent(v_order,'ecocash',v_ref,'{}'::jsonb,'ZIG',1000,25);
 PERFORM pg_temp.paynow_actor(v_admin,'service_role');
 v_payment:=public.mark_paynow_settled(v_ref,'paynow-pos-zig-hash','provider-pos-zig',NULL);
 IF NOT EXISTS(SELECT 1 FROM public.payment_entries WHERE id=v_payment AND amount=40 AND currency='USD' AND settlement_currency='ZIG' AND settlement_amount=1000 AND settlement_exchange_rate=25) THEN
  RAISE EXCEPTION 'POS full-order ZiG settlement fields were not retained';
 END IF;
 PERFORM pg_temp.paynow_actor(v_admin);
 v_cart:=public.create_pos_cart(v_wh,v_customer,'USD','immediate');
 PERFORM public.add_cart_line(v_cart,v_item,v_uom,1);
 PERFORM public.attach_pos_cart_till_session(v_cart,v_till);
 v_order:=public.prepare_pos_commerce_checkout_v2(v_cart,gen_random_uuid(),'20 minutes',NULL,NULL,NULL);
 v_result:=public.start_pos_split_payment(v_order);
 SELECT id INTO STRICT v_session FROM public.pos_split_payment_sessions WHERE commerce_order_id=v_order;
 v_result:=public.add_pos_split_payment_leg(v_session,'paynow',15,gen_random_uuid(),NULL);
 v_leg:=(v_result->>'leg_id')::uuid;
 v_denied:=false;
 BEGIN PERFORM public.create_pos_split_paynow_intent(v_leg,'ecocash','PN-SPLIT-BAD-FX-'||v_leg::text,'{}'::jsonb,'ZIG',1,25);
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'Paynow settlement amount mismatch' THEN RAISE; END IF; v_denied:=true; END;
 IF NOT v_denied THEN RAISE EXCEPTION 'POS split underpriced ZiG intent was accepted'; END IF;
 v_ref:='PN-SPLIT-ZIG-'||v_leg::text;
 v_first:=public.create_pos_split_paynow_intent(v_leg,'ecocash',v_ref,'{}'::jsonb,'ZIG',375,25);
 PERFORM pg_temp.paynow_actor(v_admin,'service_role');
 v_payment:=public.mark_paynow_settled(v_ref,'paynow-split-zig-hash','provider-split-zig',NULL);
 IF NOT EXISTS(SELECT 1 FROM public.payment_entries WHERE id=v_payment AND amount=15 AND currency='USD' AND settlement_currency='ZIG' AND settlement_amount=375 AND settlement_exchange_rate=25) THEN
  RAISE EXCEPTION 'POS split ZiG settlement fields were not retained';
 END IF;
 PERFORM pg_temp.paynow_actor(v_admin);
 v_result:=public.add_pos_split_payment_leg(v_session,'cash',25,gen_random_uuid(),NULL);
 IF NOT EXISTS(SELECT 1 FROM public.pos_split_payment_sessions WHERE id=v_session AND status='settled' AND final_invoice_id IS NOT NULL) THEN RAISE EXCEPTION 'combined ZiG split payment did not finalize'; END IF;
 -- Verified failure releases single-tender stock, without posting a sale.
 v_cart:=public.create_pos_cart(v_wh,v_customer,'USD','immediate');
 PERFORM public.add_cart_line(v_cart,v_item,v_uom,1);
 PERFORM public.attach_pos_cart_till_session(v_cart,v_till);
 v_order:=public.prepare_pos_commerce_checkout_v2(v_cart,gen_random_uuid(),'20 minutes',NULL,NULL,NULL);
 v_ref:='PN-FAIL-LOCAL-'||v_order::text;
 v_first:=public.create_pos_paynow_intent(v_order,'ecocash',v_ref);
 PERFORM pg_temp.paynow_actor(v_admin,'service_role');
 PERFORM public.mark_paynow_settled(v_ref,'paynow-fail-local-hash','provider-fail-local',NULL,NULL,NULL,NULL,false,'fixture terminal decline');
 IF NOT EXISTS(SELECT 1 FROM public.paynow_payment_intents WHERE id=v_first AND status='failed' AND payment_entry_id IS NULL) THEN RAISE EXCEPTION 'failure incorrectly settled'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.commerce_orders WHERE id=v_order AND state='payment_failed' AND sales_invoice_id IS NULL) THEN RAISE EXCEPTION 'failed checkout posted sale'; END IF;
 IF EXISTS(SELECT 1 FROM public.inventory_reservations WHERE commerce_order_id=v_order AND state='active') THEN RAISE EXCEPTION 'failed checkout stock not released'; END IF;
 IF has_table_privilege('authenticated','public.paynow_provider_sessions','SELECT') OR has_table_privilege('anon','public.paynow_provider_sessions','SELECT') THEN RAISE EXCEPTION 'private polling URLs exposed to clients'; END IF;
 RAISE NOTICE 'paynow_partial_balance_smoke: PASS';
END $$;
ROLLBACK;
