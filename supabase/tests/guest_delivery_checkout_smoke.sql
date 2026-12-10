-- Local seeded fixtures only; no provider requests, SMS or durable data.
BEGIN;
SELECT gen_random_uuid() AS request_id,gen_random_uuid() AS item_id,gen_random_uuid() AS zone_id,gen_random_uuid() AS warehouse_id \gset
INSERT INTO public.warehouses(id,code,name,is_active,is_quarantine) VALUES (:'warehouse_id','GUEST-DISPATCH','Guest delivery fixture',true,false);
INSERT INTO public.stock_items(id,oem_part_number,description,base_uom_id)
VALUES (:'item_id','GUEST-D-'||left(:'item_id',20),'Guest delivery filter',(SELECT id FROM public.uoms WHERE code='EA'));
INSERT INTO public.price_list_items(price_list_id,stock_item_id,unit_price,core_charge)
VALUES ((SELECT id FROM public.price_lists WHERE code='RETAIL'),:'item_id',25,5);
INSERT INTO public.stock_levels(stock_item_id,warehouse_id,quantity,unit_cost) VALUES (:'item_id',:'warehouse_id',10,8);
INSERT INTO private.storefront_delivery_zones(id,city,fee_usd,min_days,max_days,enabled)
VALUES (:'zone_id','Fixture City',7.5,1,3,true);
SELECT jsonb_build_array(jsonb_build_object('id',:'item_id','qty',2)) AS lines \gset
SET LOCAL ROLE anon;
SELECT public.quote_guest_delivery(:'lines'::jsonb,:'zone_id') AS quote \gset
SELECT set_config('test.delivery_lines',:'lines',true),set_config('test.delivery_request',:'request_id',true),set_config('test.delivery_quote',:'quote',true),set_config('test.delivery_zone',:'zone_id',true);
DO $$
DECLARE q jsonb:=current_setting('test.delivery_quote')::jsonb;
BEGIN
 IF q ? 'warehouse_id' OR q ? 'pickup_location' OR (q->>'total')::numeric<>67.5 OR (q->>'delivery_fee')::numeric<>7.5 THEN RAISE EXCEPTION 'delivery fee quote incorrect'; END IF;
 IF has_table_privilege('anon','private.guest_delivery_details','SELECT') OR has_function_privilege('anon','public.save_staff_storefront_delivery_zone(uuid,text,numeric,integer,integer,boolean)','EXECUTE') THEN RAISE EXCEPTION 'guest delivery data or configuration exposed'; END IF;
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
ROLLBACK;
