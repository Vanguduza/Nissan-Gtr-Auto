-- Isolated local fixture testing gtrXXXXXX invoice/order numbering,
-- guest Pay-on-Delivery reservation, and Zimbabwe standalone swipe machine settlement.
BEGIN;

SELECT gen_random_uuid() AS wh_id,
       gen_random_uuid() AS item_id,
       gen_random_uuid() AS zone_id \gset

SELECT set_config('test.zone_id', :'zone_id', true),
       set_config('test.driver_id', 'd0000000-0000-4000-8000-0000000000d1', true),
       set_config('test.buyer_id', 'c0000000-0000-4000-8000-0000000000a1', true);

INSERT INTO auth.users (
  instance_id, id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
  created_at, updated_at, confirmation_token, recovery_token,
  email_change_token_new, email_change
)
VALUES (
  '00000000-0000-0000-0000-000000000000',
  'd0000000-0000-4000-8000-0000000000d1',
  'authenticated',
  'authenticated',
  'gtr-zw-swipe-driver@gtr.local',
  crypt('local-dev-driver', gen_salt('bf')),
  now(),
  '{"provider":"email","providers":["email"]}'::jsonb,
  '{}'::jsonb,
  now(), now(), '', '', '', ''
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (id, full_name, is_staff)
VALUES ('d0000000-0000-4000-8000-0000000000d1', 'GTR Smoke Driver', true)
ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name, is_staff = true;

INSERT INTO public.staff_roles (user_id, role)
VALUES ('d0000000-0000-4000-8000-0000000000d1', 'driver')
ON CONFLICT DO NOTHING;

INSERT INTO public.warehouses(id, code, name, is_active, is_quarantine)
VALUES (:'wh_id', 'GTR-NUM-WH', 'GTR Number Warehouse', true, false);

INSERT INTO public.stock_items(id, oem_part_number, description, base_uom_id)
VALUES (:'item_id', 'GTR-NUM-' || left(:'item_id', 16), 'GTR numbering test filter', (SELECT id FROM public.uoms WHERE code = 'EA'));

INSERT INTO public.price_list_items(price_list_id, stock_item_id, unit_price, core_charge)
VALUES ((SELECT id FROM public.price_lists WHERE code = 'RETAIL'), :'item_id', 25, 0);

SELECT set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true),
       set_config('request.jwt.claim.role', 'authenticated', true),
       set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

SELECT public.post_stock_receipt(
  :'wh_id',
  'GTR numbering stock receipt',
  jsonb_build_array(jsonb_build_object(
    'stock_item_id', :'item_id',
    'uom_id', (SELECT id FROM public.uoms WHERE code = 'EA'),
    'qty', 10,
    'unit_cost', 8,
    'currency', 'USD',
    'valuation_method', 'FIFO'
  ))
);

INSERT INTO private.storefront_delivery_zones(id, city, fee_usd, min_days, max_days, enabled)
VALUES (:'zone_id', 'Harare', 5, 1, 2, true);

-- Silence receipt outbox notifications on the seeded storefront buyer inside this rolled-back test.
DO $$
DECLARE
  v_cust UUID;
BEGIN
  SELECT id INTO STRICT v_cust FROM public.customers WHERE profile_id = current_setting('test.buyer_id')::uuid;
  UPDATE public.customers
  SET sms_receipts = false, email_receipts = false, whatsapp_receipts = false, credit_hold = false
  WHERE id = v_cust;
  IF NOT EXISTS (SELECT 1 FROM public.customer_addresses WHERE customer_id = v_cust) THEN
    INSERT INTO public.customer_addresses(customer_id, label, line1, city, country, is_default)
    VALUES (v_cust, 'Home', '10 Samora Machel Ave', 'Harare', 'Zimbabwe', true);
  END IF;
END $$;

-- 1) Admin configures both android_intent_v1 and zw_paired_terminal_v1 swipe machines.
DO $$
DECLARE
  v_zw_term UUID;
  v_intent_term UUID;
BEGIN
  v_zw_term := public.upsert_pos_card_terminal(
    NULL,
    'ZW-CBZ-01',
    'CBZ ZimSwitch Swipe',
    'CBZ Bank / ZimSwitch',
    'TID-CBZ-001',
    'zw_paired_terminal_v1',
    jsonb_build_object('terminal_model', 'Verifone V240m', 'supported_schemes', 'ZimSwitch,Visa,Mastercard'),
    NULL,
    'drv-phone-01',
    true
  );
  IF NOT EXISTS (
    SELECT 1 FROM public.pos_card_terminals
    WHERE id = v_zw_term
      AND adapter_key = 'zw_paired_terminal_v1'
      AND adapter_config->>'connection_mode' = 'bluetooth_or_standalone'
  ) THEN
    RAISE EXCEPTION 'zw_paired_terminal_v1 terminal did not persist expected connection_mode';
  END IF;
  PERFORM public.set_pos_card_terminal_delivery_enabled(v_zw_term, true);
  PERFORM set_config('test.zw_term', v_zw_term::text, true);

  v_intent_term := public.upsert_pos_card_terminal(
    NULL,
    'ZW-SMART-01',
    'SmartPOS PAX A920',
    'Stanbic Bank',
    'TID-SB-001',
    'android_intent_v1',
    jsonb_build_object('package_name', 'zw.co.stanbic.pos', 'purchase_action', 'zw.co.stanbic.pos.SALE'),
    NULL,
    'drv-phone-02',
    true
  );
  IF v_intent_term IS NULL THEN
    RAISE EXCEPTION 'android_intent_v1 terminal failed';
  END IF;
END $$;

-- 2) Customer storefront checkout carries gtrXXXXXX from commerce_orders to sales_invoices.
SELECT set_config('request.jwt.claim.sub', 'c0000000-0000-4000-8000-0000000000a1', true),
       set_config('request.jwt.claim.role', 'authenticated', true),
       set_config('request.jwt.claims', '{"sub":"c0000000-0000-4000-8000-0000000000a1","role":"authenticated"}', true);

DO $$
DECLARE
  v_wh UUID;
  v_cart UUID;
  v_order UUID;
  v_order_doc TEXT;
  v_json JSONB;
BEGIN
  SELECT id INTO STRICT v_wh FROM public.warehouses WHERE code = 'GTR-NUM-WH';
  v_cart := public.create_customer_cart(v_wh, 'USD', 'dispatch', 1);
  PERFORM public.add_customer_cart_line(v_cart, (SELECT id FROM public.stock_items WHERE oem_part_number LIKE 'GTR-NUM-%' LIMIT 1), (SELECT id FROM public.uoms WHERE code = 'EA'), 1);
  v_order := public.checkout_customer_cart(v_cart, gen_random_uuid());
  SELECT document_number INTO v_order_doc FROM public.commerce_orders WHERE id = v_order;
  IF v_order_doc IS NULL OR v_order_doc !~ '^gtr[0-9]{6,}$' THEN
    RAISE EXCEPTION 'commerce_orders document_number not gtrXXXXXX: %', v_order_doc;
  END IF;
  v_json := public.get_customer_order(v_order);
  IF v_json->>'document_number' IS DISTINCT FROM v_order_doc THEN
    RAISE EXCEPTION 'get_customer_order did not return gtrXXXXXX: %', v_json;
  END IF;
  PERFORM set_config('test.paynow_order', v_order::text, true);
  PERFORM set_config('test.paynow_doc', v_order_doc, true);
END $$;

-- 3) Direct Pay-on-Delivery (card_on_delivery) generates gtrXXXXXX invoice and settles via paired zw_paired_terminal_v1.
DO $$
DECLARE
  v_wh UUID;
  v_cart UUID;
  v_inv UUID;
  v_inv_doc TEXT;
BEGIN
  SELECT id INTO STRICT v_wh FROM public.warehouses WHERE code = 'GTR-NUM-WH';
  v_cart := public.create_customer_cart(v_wh, 'USD', 'dispatch', 1);
  PERFORM public.add_customer_cart_line(v_cart, (SELECT id FROM public.stock_items WHERE oem_part_number LIKE 'GTR-NUM-%' LIMIT 1), (SELECT id FROM public.uoms WHERE code = 'EA'), 1);
  v_inv := public.checkout_customer_cart_v2(v_cart, 'card_on_delivery');
  SELECT document_number INTO v_inv_doc FROM public.sales_invoices WHERE id = v_inv;
  IF v_inv_doc IS NULL OR v_inv_doc !~ '^gtr[0-9]{6,}$' THEN
    RAISE EXCEPTION 'POD sales_invoices document_number not gtrXXXXXX: %', v_inv_doc;
  END IF;
  PERFORM set_config('test.pod_inv', v_inv::text, true);
END $$;

-- Finalize the prepay commerce order and verify the exact same gtrXXXXXX lands on sales_invoices.
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true),
       set_config('request.jwt.claim.role', 'service_role', true),
       set_config('request.jwt.claims', '{"role":"service_role"}', true);
DO $$
DECLARE
  v_order UUID := current_setting('test.paynow_order')::uuid;
  v_doc TEXT := current_setting('test.paynow_doc');
  v_inv UUID;
BEGIN
  v_inv := private.finalize_commerce_order(v_order);
  IF NOT EXISTS (SELECT 1 FROM public.sales_invoices WHERE id = v_inv AND document_number = v_doc) THEN
    RAISE EXCEPTION 'finalized invoice did not preserve commerce order gtrXXXXXX %', v_doc;
  END IF;
END $$;

-- Create pick/DN/delivery job for the card_on_delivery invoice and verify driver pairing + standalone swipe settlement.
SELECT set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true),
       set_config('request.jwt.claim.role', 'authenticated', true),
       set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
DO $$
DECLARE
  v_inv UUID := current_setting('test.pod_inv')::uuid;
  v_line UUID;
  v_pick UUID;
  v_dn UUID;
  v_job UUID;
  v_driver UUID := current_setting('test.driver_id')::uuid;
BEGIN
  SELECT id INTO STRICT v_line FROM public.sales_invoice_lines WHERE invoice_id = v_inv AND issues_stock LIMIT 1;
  SELECT id INTO v_pick FROM public.pick_lists WHERE sales_invoice_id = v_inv LIMIT 1;
  IF v_pick IS NULL THEN
    v_pick := public.create_pick_list(v_inv, jsonb_build_array(jsonb_build_object('sales_invoice_line_id', v_line, 'qty', 1)));
  END IF;
  PERFORM public.confirm_pick_lines(v_pick, jsonb_build_array(jsonb_build_object('sales_invoice_line_id', v_line, 'qty_picked', 1)));
  SELECT dj.id INTO v_job
  FROM public.delivery_jobs dj
  JOIN public.delivery_notes dn ON dn.id = dj.delivery_note_id
  WHERE dn.sales_invoice_id = v_inv
  ORDER BY dj.created_at DESC LIMIT 1;
  IF v_job IS NULL THEN
    v_dn := public.create_delivery_note(v_inv, jsonb_build_array(jsonb_build_object('sales_invoice_line_id', v_line, 'qty', 1)), v_pick);
    PERFORM public.submit_delivery_note(v_dn);
    v_job := public.create_delivery_job(v_dn, NULL, now() + interval '2 hours', 'zw swipe smoke');
  END IF;
  PERFORM public.assign_delivery_job(v_job, v_driver, true);
  UPDATE public.delivery_jobs SET status = 'dispatched' WHERE id = v_job;
  PERFORM set_config('test.pod_job', v_job::text, true);
END $$;

SELECT set_config('request.jwt.claim.sub', 'd0000000-0000-4000-8000-0000000000d1', true),
       set_config('request.jwt.claim.role', 'authenticated', true),
       set_config('request.jwt.claims', '{"sub":"d0000000-0000-4000-8000-0000000000d1","role":"authenticated"}', true);
DO $$
DECLARE
  v_term UUID := current_setting('test.zw_term')::uuid;
  v_job UUID := current_setting('test.pod_job')::uuid;
  v_spki TEXT := encode(convert_to(repeat('K', 294), 'UTF8'), 'base64');
  v_sha TEXT := encode(extensions.digest(convert_to(repeat('K', 294), 'UTF8'), 'sha256'), 'hex');
  v_attempt JSONB;
  v_attempt_id UUID;
BEGIN
  PERFORM public.register_delivery_card_terminal_device_key(v_term, 'drv-phone-01', v_spki, v_sha);
  v_attempt := public.begin_delivery_card_terminal_payment(v_job, v_term, 'drv-phone-01', 25, gen_random_uuid());
  v_attempt_id := (v_attempt->>'attempt_id')::uuid;
  PERFORM set_config('test.attempt_id', v_attempt_id::text, true);
END $$;

RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true),
       set_config('request.jwt.claim.role', 'service_role', true),
       set_config('request.jwt.claims', '{"role":"service_role"}', true);
DO $$
DECLARE
  v_attempt_id UUID := current_setting('test.attempt_id')::uuid;
  v_driver UUID := current_setting('test.driver_id')::uuid;
BEGIN
  PERFORM public.record_pos_card_terminal_result(
    v_driver, v_attempt_id, 'approved', 'ZW-TXN-001', '123456789012', 'AUTH99', '4321', 'ZimSwitch', '00', 'Approved'
  );
END $$;

SELECT set_config('request.jwt.claim.sub', 'd0000000-0000-4000-8000-0000000000d1', true),
       set_config('request.jwt.claim.role', 'authenticated', true),
       set_config('request.jwt.claims', '{"sub":"d0000000-0000-4000-8000-0000000000d1","role":"authenticated"}', true);
DO $$
DECLARE
  v_res JSONB;
BEGIN
  v_res := public.finalize_delivery_card_terminal_payment(current_setting('test.attempt_id')::uuid);
  IF v_res->>'status' <> 'settled' THEN
    RAISE EXCEPTION 'zw_paired_terminal_v1 payment did not settle: %', v_res;
  END IF;
END $$;

-- 4) Guest Pay-on-Delivery RPC permissions and gtrXXXXXX reference.
DO $$
BEGIN
  IF has_function_privilege('authenticated', 'public.checkout_guest_delivery_on_delivery(uuid,text,jsonb,numeric,text,text,uuid,text,text,public.delivery_payment_method)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated role must not execute guest POD RPC';
  END IF;
END $$;

SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claim.sub', '', true),
       set_config('request.jwt.claim.role', 'anon', true),
       set_config('request.jwt.claims', '{"role":"anon"}', true);
DO $$
DECLARE
  v_item UUID;
  v_zone UUID := current_setting('test.zone_id')::uuid;
  v_receipt JSONB;
BEGIN
  SELECT id INTO STRICT v_item FROM public.stock_items WHERE oem_part_number LIKE 'GTR-NUM-%' LIMIT 1;
  v_receipt := public.checkout_guest_delivery_on_delivery(
    gen_random_uuid(),
    repeat('e', 64),
    jsonb_build_array(jsonb_build_object('id', v_item, 'qty', 1)),
    30,
    'Guest POD Buyer',
    '+263771110099',
    v_zone,
    '25 Samora Machel Ave',
    'CBD',
    'card_on_delivery'
  );
  IF v_receipt->>'reference' IS NULL OR v_receipt->>'reference' !~ '^gtr[0-9]{6,}$' THEN
    RAISE EXCEPTION 'guest POD reference not gtrXXXXXX: %', v_receipt;
  END IF;
  IF v_receipt->>'delivery_payment_method' IS DISTINCT FROM 'card_on_delivery' THEN
    RAISE EXCEPTION 'guest POD payment method lost: %', v_receipt;
  END IF;
END $$;

ROLLBACK;
