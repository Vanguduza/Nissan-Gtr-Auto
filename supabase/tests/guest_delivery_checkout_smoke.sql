-- Local seeded fixtures only; no provider requests, SMS or durable data.
BEGIN;
SELECT gen_random_uuid() AS request_id,gen_random_uuid() AS item_id,gen_random_uuid() AS zone_id,gen_random_uuid() AS warehouse_id \gset
INSERT INTO public.warehouses(id,code,name,is_active,is_quarantine) VALUES (:'warehouse_id','GUEST-DISPATCH','Guest delivery fixture',true,false);
INSERT INTO public.stock_items(id,oem_part_number,description,base_uom_id)
VALUES (:'item_id','GUEST-D-'||left(:'item_id',20),'Guest delivery filter',(SELECT id FROM public.uoms WHERE code='EA'));
INSERT INTO public.price_list_items(price_list_id,stock_item_id,unit_price,core_charge)
VALUES ((SELECT id FROM public.price_lists WHERE code='RETAIL'),:'item_id',25,5);
SELECT set_config('request.jwt.claim.sub','a0000000-0000-4000-8000-000000000001',true),set_config('request.jwt.claim.role','authenticated',true),set_config('request.jwt.claims','{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
SELECT public.post_stock_receipt(:'warehouse_id','Guest delivery test receipt',jsonb_build_array(jsonb_build_object('stock_item_id',:'item_id','uom_id',(SELECT id FROM public.uoms WHERE code='EA'),'qty',10,'unit_cost',8,'currency','USD','valuation_method','FIFO')));
SELECT set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claim.role','anon',true),set_config('request.jwt.claims','{"role":"anon"}',true);
INSERT INTO private.storefront_delivery_zones(id,city,fee_usd,min_days,max_days,enabled)
VALUES (:'zone_id','Fixture City',7.5,1,3,true);
SELECT jsonb_build_array(jsonb_build_object('id',:'item_id','qty',2)) AS lines \gset
DO $$ BEGIN
 IF has_table_privilege('anon','private.guest_delivery_details','SELECT') OR has_function_privilege('anon','public.save_staff_storefront_delivery_zone(uuid,text,numeric,integer,integer,boolean)','EXECUTE') THEN RAISE EXCEPTION 'guest delivery data or configuration exposed'; END IF;
END $$;
SET LOCAL ROLE anon;
SELECT public.quote_guest_delivery(:'lines'::jsonb,:'zone_id') AS quote \gset
SELECT set_config('test.delivery_lines',:'lines',true),set_config('test.delivery_request',:'request_id',true),set_config('test.delivery_quote',:'quote',true),set_config('test.delivery_zone',:'zone_id',true);
DO $$
DECLARE q jsonb:=current_setting('test.delivery_quote')::jsonb;
BEGIN
 IF q ? 'warehouse_id' OR q ? 'pickup_location' OR (q->>'total')::numeric<>67.5 OR (q->>'delivery_fee')::numeric<>7.5 THEN RAISE EXCEPTION 'delivery fee quote incorrect'; END IF;
 BEGIN
  PERFORM public.checkout_guest_delivery(current_setting('test.delivery_request')::uuid,repeat('c',64),current_setting('test.delivery_lines')::jsonb,60,'Fixture Guest','+263700000003',current_setting('test.delivery_zone')::uuid,'123 Fixture Street','Fixture Suburb');
  RAISE EXCEPTION 'omitted delivery fee accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Price changed.%' THEN RAISE; END IF; END;
END $$;
SELECT public.checkout_guest_delivery(:'request_id',repeat('c',64),:'lines'::jsonb,67.5,'Fixture Guest','+263700000003',:'zone_id','123 Fixture Street','Fixture Suburb') AS receipt \gset
SELECT set_config('test.delivery_receipt',:'receipt',true);
DO $$
DECLARE r jsonb:=current_setting('test.delivery_receipt')::jsonb;
BEGIN
 IF r->>'state'<>'awaiting_payment' OR r->>'fulfillment_mode'<>'dispatch' OR (r->>'total')::numeric<>67.5 OR r->>'delivery_city'<>'Fixture City' OR r->>'paid'<>'false' OR r->>'pickup_location' IS NOT NULL THEN RAISE EXCEPTION 'incorrect dispatch receipt'; END IF;
 IF public.checkout_guest_delivery(current_setting('test.delivery_request')::uuid,repeat('c',64),current_setting('test.delivery_lines')::jsonb,67.5,'Fixture Guest','+263700000003',current_setting('test.delivery_zone')::uuid,'123 Fixture Street','Fixture Suburb') IS DISTINCT FROM r THEN RAISE EXCEPTION 'delivery retry duplicated order'; END IF;
 IF public.guest_checkout_status(current_setting('test.delivery_request')::uuid,repeat('d',64)) IS NOT NULL THEN RAISE EXCEPTION 'guest order token ignored'; END IF;
END $$;
RESET ROLE;
DO $$
DECLARE o uuid:=(current_setting('test.delivery_receipt')::jsonb->>'order_id')::uuid;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.commerce_orders co JOIN public.pos_carts c ON c.id=co.cart_id JOIN public.customer_addresses a ON a.customer_id=co.customer_id WHERE co.id=o AND co.fulfillment_mode='dispatch' AND c.delivery_payment_method='prepay' AND a.line1='123 Fixture Street' AND a.city='Fixture City') THEN RAISE EXCEPTION 'delivery address or prepay not persisted'; END IF;
 IF (SELECT sum(reserved_qty) FROM public.inventory_reservations WHERE commerce_order_id=o)<>2 THEN RAISE EXCEPTION 'non-stock fee reserved inventory'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.commerce_orders co JOIN public.pos_cart_lines l ON l.cart_id=co.cart_id JOIN public.stock_items s ON s.id=l.stock_item_id WHERE co.id=o AND s.oem_part_number='GTR-DELIVERY-SERVICE' AND NOT l.issues_stock AND l.line_total=7.5) THEN RAISE EXCEPTION 'delivery fee not in accounting cart'; END IF;
 IF has_function_privilege('authenticated','public.checkout_guest_delivery(uuid,text,jsonb,numeric,text,text,uuid,text,text)','EXECUTE') THEN RAISE EXCEPTION 'signed-in guest bypass'; END IF;
END $$;
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.role','service_role',true),set_config('request.jwt.claims','{"role":"service_role"}',true);
SELECT public.claim_guest_paynow_checkout(:'request_id',repeat('c',64)) AS intent \gset
RESET ROLE;
DO $$
DECLARE o uuid:=(current_setting('test.delivery_receipt')::jsonb->>'order_id')::uuid;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.paynow_payment_intents WHERE commerce_order_id=o AND amount=67.5 AND status='pending') THEN RAISE EXCEPTION 'payment missing delivery charge'; END IF;
END $$;
-- Settlement is synthetic, in this rolled-back local fixture only.
DO $$
DECLARE o uuid:=(current_setting('test.delivery_receipt')::jsonb->>'order_id')::uuid;
 ext text; payment uuid; inv uuid; line uuid; pick uuid; dn uuid; job uuid; r jsonb;
BEGIN
 SELECT external_ref INTO STRICT ext FROM public.paynow_payment_intents WHERE commerce_order_id=o;
 payment:=public.mark_paynow_settled(ext,'guest-delivery-fixture-'||o,'fixture-provider',NULL);
 SELECT sales_invoice_id INTO inv FROM public.commerce_orders WHERE id=o AND settled_payment_entry_id=payment;
 IF inv IS NULL OR NOT EXISTS(SELECT 1 FROM public.sales_invoices WHERE id=inv AND total=67.5 AND amount_paid=67.5 AND fulfillment_mode='dispatch' AND delivery_payment_method='prepay' AND status='posted') THEN RAISE EXCEPTION 'guest delivery settlement failed: %',(SELECT payment_exception FROM public.commerce_orders WHERE id=o); END IF;
 IF NOT EXISTS(SELECT 1 FROM public.inventory_reservations WHERE commerce_order_id=o AND state='allocated' AND reserved_qty=2) THEN RAISE EXCEPTION 'dispatch stock not allocated'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.sales_invoice_lines l JOIN public.stock_items s ON s.id=l.stock_item_id WHERE l.invoice_id=inv AND s.oem_part_number='GTR-DELIVERY-SERVICE' AND NOT l.issues_stock AND l.line_total=7.5) THEN RAISE EXCEPTION 'delivery fee missing from posted invoice'; END IF;
 IF public.mark_paynow_settled(ext,'guest-delivery-fixture-'||o,'fixture-provider',NULL) IS DISTINCT FROM payment THEN RAISE EXCEPTION 'duplicate provider event changed payment'; END IF;
 PERFORM set_config('request.jwt.claim.sub','a0000000-0000-4000-8000-000000000001',true);
 PERFORM set_config('request.jwt.claim.role','authenticated',true);
 PERFORM set_config('request.jwt.claims','{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
 SELECT id INTO STRICT line FROM public.sales_invoice_lines WHERE invoice_id=inv AND NOT is_core_charge AND issues_stock;
 SELECT id INTO pick FROM public.pick_lists WHERE sales_invoice_id=inv AND status='draft' LIMIT 1;
 IF pick IS NULL THEN pick:=public.create_pick_list(inv,jsonb_build_array(jsonb_build_object('sales_invoice_line_id',line,'qty',2))); END IF;
 PERFORM public.confirm_pick_lines(pick,jsonb_build_array(jsonb_build_object('sales_invoice_line_id',line,'qty_picked',2)));
 SELECT dj.id INTO job FROM public.delivery_jobs dj JOIN public.delivery_notes n ON n.id=dj.delivery_note_id WHERE n.sales_invoice_id=inv ORDER BY dj.created_at DESC LIMIT 1;
 IF job IS NULL THEN RAISE EXCEPTION 'paid guest dispatch did not produce a delivery job'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.delivery_jobs WHERE id=job AND notes LIKE '%123 Fixture Street, Fixture Suburb, Fixture City, Zimbabwe%') THEN RAISE EXCEPTION 'guest delivery address not transferred to job'; END IF;
 r:=public.guest_checkout_status(current_setting('test.delivery_request')::uuid,repeat('c',64));
 IF r->>'paid'<>'true' OR r->>'invoice_created'<>'true' OR r->>'delivery_status' IS NULL OR r::text LIKE '%123 Fixture Street%' THEN RAISE EXCEPTION 'guest delivery status missing or exposes address'; END IF;
END $$;
ROLLBACK;
