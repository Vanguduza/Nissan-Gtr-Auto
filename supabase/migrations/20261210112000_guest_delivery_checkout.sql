-- Delivery is opt-in per actual business-configured Zimbabwe city. The
-- configured charge uses an ordinary non-stock sale line (no stock reservation).
-- No default charge, city coverage, or delivery promise is invented.
CREATE TABLE private.storefront_delivery_zones(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 city text NOT NULL CHECK(length(trim(city)) BETWEEN 2 AND 80),
 fee_usd numeric(12,2) NOT NULL CHECK(fee_usd>=0),
 min_days integer NOT NULL CHECK(min_days BETWEEN 0 AND 60),
 max_days integer NOT NULL CHECK(max_days BETWEEN min_days AND 60),
 enabled boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX storefront_delivery_zone_city ON private.storefront_delivery_zones(lower(trim(city)));
CREATE TABLE private.guest_delivery_details(
 order_id uuid PRIMARY KEY REFERENCES public.commerce_orders(id),
 zone_id uuid NOT NULL REFERENCES private.storefront_delivery_zones(id),
 city text NOT NULL, line1 text NOT NULL, line2 text NOT NULL DEFAULT '',
 fee_usd numeric(12,2) NOT NULL, min_days integer NOT NULL,max_days integer NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.storefront_delivery_zones ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.guest_delivery_details ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.storefront_delivery_zones,private.guest_delivery_details FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.list_guest_delivery_zones() RETURNS TABLE(id uuid,city text,fee_usd numeric,min_days integer,max_days integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT z.id,z.city,z.fee_usd,z.min_days,z.max_days FROM private.storefront_delivery_zones z WHERE z.enabled ORDER BY lower(z.city),z.id LIMIT 100;
$$;
REVOKE ALL ON FUNCTION public.list_guest_delivery_zones() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_guest_delivery_zones() TO anon,authenticated;
CREATE FUNCTION public.list_staff_storefront_delivery_zones() RETURNS SETOF private.storefront_delivery_zones
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT private.referral_finance_allowed() THEN RAISE EXCEPTION 'finance staff required' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT * FROM private.storefront_delivery_zones ORDER BY lower(city),id LIMIT 100;
END $$;
REVOKE ALL ON FUNCTION public.list_staff_storefront_delivery_zones() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.list_staff_storefront_delivery_zones() TO authenticated;
CREATE FUNCTION public.save_staff_storefront_delivery_zone(p_id uuid,p_city text,p_fee_usd numeric,p_min_days integer,p_max_days integer,p_enabled boolean) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_id uuid;
BEGIN
 IF NOT private.referral_finance_allowed() THEN RAISE EXCEPTION 'finance staff required' USING ERRCODE='42501'; END IF;
 IF p_id IS NULL THEN
  INSERT INTO private.storefront_delivery_zones(city,fee_usd,min_days,max_days,enabled) VALUES(trim(p_city),p_fee_usd,p_min_days,p_max_days,p_enabled) RETURNING id INTO v_id;
 ELSE
  UPDATE private.storefront_delivery_zones SET city=trim(p_city),fee_usd=p_fee_usd,min_days=p_min_days,max_days=p_max_days,enabled=p_enabled WHERE id=p_id RETURNING id INTO v_id;
  IF v_id IS NULL THEN RAISE EXCEPTION 'delivery zone unavailable'; END IF;
 END IF;
 RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.save_staff_storefront_delivery_zone(uuid,text,numeric,integer,integer,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.save_staff_storefront_delivery_zone(uuid,text,numeric,integer,integer,boolean) TO authenticated;
CREATE FUNCTION private.guest_delivery_quote(p_lines jsonb,p_zone_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE z private.storefront_delivery_zones%ROWTYPE; q jsonb;
BEGIN
 SELECT * INTO z FROM private.storefront_delivery_zones WHERE id=p_zone_id AND enabled;
 IF NOT FOUND THEN RAISE EXCEPTION 'Delivery is unavailable for this city'; END IF;
 q:=private.guest_retail_quote(p_lines);
 RETURN q||jsonb_build_object('parts_total',(q->>'total')::numeric,'total',(q->>'total')::numeric+z.fee_usd,'delivery_fee',z.fee_usd,'delivery_city',z.city,'min_days',z.min_days,'max_days',z.max_days);
END $$;
REVOKE ALL ON FUNCTION private.guest_delivery_quote(jsonb,uuid) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.quote_guest_delivery(p_lines jsonb,p_zone_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$ SELECT private.guest_delivery_quote(p_lines,p_zone_id)-'warehouse_id'-'pickup_location' $$;
REVOKE ALL ON FUNCTION public.quote_guest_delivery(jsonb,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.quote_guest_delivery(jsonb,uuid) TO anon;
CREATE OR REPLACE FUNCTION public.guest_checkout_status(p_request_id uuid,p_token text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('order_id',o.id,'reference',c.document_number,'state',o.state,'total',o.total,'expires_at',o.reservation_expires_at,
 'pickup_location',CASE WHEN d.order_id IS NULL THEN w.name ELSE NULL END,'fulfillment_mode',o.fulfillment_mode,
 'paid',o.settled_payment_entry_id IS NOT NULL,'invoice_created',o.sales_invoice_id IS NOT NULL,
 'delivery_city',d.city,'delivery_fee',d.fee_usd,'min_days',d.min_days,'max_days',d.max_days,
 'delivery_status',j.status,'delivery_eta',j.eta_at)
 FROM private.guest_checkout_requests g JOIN public.commerce_orders o ON o.id=g.order_id JOIN public.pos_carts c ON c.id=o.cart_id JOIN public.warehouses w ON w.id=o.warehouse_id
 LEFT JOIN private.guest_delivery_details d ON d.order_id=o.id
 LEFT JOIN LATERAL(SELECT dj.status,dj.eta_at FROM public.delivery_jobs dj JOIN public.delivery_notes dn ON dn.id=dj.delivery_note_id WHERE dn.sales_invoice_id=o.sales_invoice_id ORDER BY CASE dj.status WHEN 'dispatched' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,dj.created_at DESC,dj.id LIMIT 1)j ON true
 WHERE g.request_id=p_request_id AND length(p_token)=64 AND g.token_hash=sha256(convert_to(p_token,'UTF8'));
$$;
CREATE FUNCTION public.checkout_guest_delivery(p_request_id uuid,p_token text,p_lines jsonb,p_expected_total numeric,p_name text,p_phone text,p_zone_id uuid,p_line1 text,p_line2 text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_quote jsonb; v_line jsonb; v_cust uuid; v_cart uuid; v_order uuid; v_warehouse uuid;
  v_retail uuid; v_uom uuid; v_line_id uuid; v_existing jsonb; v_phone_hash bytea; v_zone private.storefront_delivery_zones%ROWTYPE; v_fee_item uuid;
BEGIN
  IF p_request_id IS NULL OR coalesce(p_token,'') !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Secure checkout reference required'; END IF;
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'Use the signed-in checkout'; END IF;
  IF length(trim(coalesce(p_name,''))) NOT BETWEEN 2 AND 100 OR coalesce(p_phone,'') !~ '^\+[1-9][0-9]{7,14}$' THEN RAISE EXCEPTION 'Enter a name and international contact number'; END IF;
  -- Serialize guest reservations so retries and aggregate abuse bounds are atomic.
  PERFORM pg_advisory_xact_lock(912602101);
  IF EXISTS(SELECT 1 FROM private.guest_checkout_requests WHERE request_id=p_request_id) THEN
    v_existing := public.guest_checkout_status(p_request_id,p_token);
    IF v_existing IS NULL THEN RAISE EXCEPTION 'Checkout reference unavailable'; END IF;
    RETURN v_existing;
  END IF;
  v_phone_hash:=sha256(convert_to(p_phone,'UTF8'));
  IF (SELECT count(*) FROM private.guest_checkout_requests WHERE phone_hash=v_phone_hash AND created_at>now()-interval '1 hour')>=3
    OR EXISTS(SELECT 1 FROM private.guest_checkout_requests g JOIN public.commerce_orders o ON o.id=g.order_id WHERE g.phone_hash=v_phone_hash AND o.state IN ('awaiting_payment','payment_processing','payment_failed') AND o.reservation_expires_at>now())
    OR (SELECT count(*) FROM private.guest_checkout_requests g JOIN public.commerce_orders o ON o.id=g.order_id WHERE o.state IN ('awaiting_payment','payment_processing','payment_failed') AND o.reservation_expires_at>now())>=15
    OR (SELECT count(*) FROM private.guest_checkout_requests WHERE created_at>now()-interval '1 hour')>=60 THEN
    RAISE EXCEPTION 'Guest reservation limit reached. Contact the store or try again later.';
  END IF;
  IF length(trim(coalesce(p_line1,''))) NOT BETWEEN 5 AND 200 OR length(coalesce(p_line2,''))>200 OR coalesce(p_line1,'') ~ '[[:cntrl:]]' OR coalesce(p_line2,'') ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Enter a valid delivery street address'; END IF;
  SELECT * INTO v_zone FROM private.storefront_delivery_zones WHERE id=p_zone_id AND enabled FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Delivery is unavailable for this city'; END IF;
  v_quote:=private.guest_delivery_quote(p_lines,p_zone_id);
  IF p_expected_total IS DISTINCT FROM (v_quote->>'total')::numeric THEN RAISE EXCEPTION 'Price changed. Review the refreshed cart before placing the order.'; END IF;
  v_warehouse:=(v_quote->>'warehouse_id')::uuid;
  SELECT id INTO STRICT v_retail FROM public.price_lists WHERE code='RETAIL' AND is_active AND currency='USD';
  -- Separate walk-in retail identity; never bind by phone to an existing account.
  INSERT INTO public.customers(display_name,phone_e164,price_list_id,currency,credit_limit,marketing_opt_in,sms_receipts,email_receipts,whatsapp_receipts)
    VALUES(trim(p_name),p_phone,v_retail,'USD',0,false,false,false,false) RETURNING id INTO v_cust;
  INSERT INTO public.pos_carts(document_number,customer_id,warehouse_id,currency,exchange_rate_applied,fulfillment_mode,channel,delivery_payment_method)
    VALUES(public.next_series_value('CART-'),v_cust,v_warehouse,'USD',1,'dispatch','storefront','prepay') RETURNING id INTO v_cart;
  FOR v_line IN SELECT value FROM jsonb_array_elements(v_quote->'lines') LOOP
    SELECT base_uom_id INTO STRICT v_uom FROM public.stock_items WHERE id=(v_line->>'id')::uuid;
    INSERT INTO public.pos_cart_lines(cart_id,stock_item_id,uom_id,qty,qty_base,unit_price,line_total,is_core_charge,issues_stock)
    VALUES(v_cart,(v_line->>'id')::uuid,v_uom,(v_line->>'qty')::numeric,(v_line->>'qty')::numeric,(v_line->>'unit_price')::numeric,round((v_line->>'unit_price')::numeric*(v_line->>'qty')::numeric,2),false,true)
    RETURNING id INTO v_line_id;
    IF (v_line->>'core_charge')::numeric>0 THEN
      INSERT INTO public.pos_cart_lines(cart_id,stock_item_id,parent_line_id,uom_id,qty,qty_base,unit_price,line_total,is_core_charge,issues_stock)
      VALUES(v_cart,(v_line->>'id')::uuid,v_line_id,v_uom,(v_line->>'qty')::numeric,(v_line->>'qty')::numeric,(v_line->>'core_charge')::numeric,round((v_line->>'core_charge')::numeric*(v_line->>'qty')::numeric,2),true,false);
    END IF;
  END LOOP;
  INSERT INTO public.customer_addresses(customer_id,label,line1,line2,city,country,is_default) VALUES(v_cust,'Guest delivery',trim(p_line1),nullif(trim(p_line2),''),v_zone.city,'Zimbabwe',true);
  IF v_zone.fee_usd>0 THEN
    -- Create the non-stock service SKU only on actual paid-delivery checkout;
    -- it has neither catalogue price nor inventory and is not a retail part.
    INSERT INTO public.stock_items(oem_part_number,description,base_uom_id)
      SELECT 'GTR-DELIVERY-SERVICE','Delivery service charge',id FROM public.uoms WHERE code='EA'
      ON CONFLICT(oem_part_number) DO NOTHING;
    SELECT id,base_uom_id INTO STRICT v_fee_item,v_uom FROM public.stock_items WHERE oem_part_number='GTR-DELIVERY-SERVICE'
     AND NOT EXISTS(SELECT 1 FROM public.stock_levels sl WHERE sl.stock_item_id=stock_items.id)
     AND NOT EXISTS(SELECT 1 FROM public.price_list_items pli WHERE pli.stock_item_id=stock_items.id);
    IF v_uom IS NULL THEN RAISE EXCEPTION 'Delivery service item unavailable'; END IF;
    INSERT INTO public.pos_cart_lines(cart_id,stock_item_id,uom_id,qty,qty_base,unit_price,line_total,is_core_charge,issues_stock)
    VALUES(v_cart,v_fee_item,v_uom,1,1,v_zone.fee_usd,v_zone.fee_usd,false,false);
  END IF;
  v_order:=private.prepare_storefront_checkout_for_customer(v_cust,v_cart,p_request_id,interval '20 minutes');
  INSERT INTO private.guest_delivery_details(order_id,zone_id,city,line1,line2,fee_usd,min_days,max_days)
  VALUES(v_order,v_zone.id,v_zone.city,trim(p_line1),coalesce(trim(p_line2),''),v_zone.fee_usd,v_zone.min_days,v_zone.max_days);
  INSERT INTO private.guest_checkout_requests(request_id,token_hash,phone_hash,order_id)
    VALUES(p_request_id,sha256(convert_to(p_token,'UTF8')),v_phone_hash,v_order);
  RETURN public.guest_checkout_status(p_request_id,p_token);
END; $$;


REVOKE ALL ON FUNCTION public.checkout_guest_delivery(uuid,text,jsonb,numeric,text,text,uuid,text,text) FROM PUBLIC,authenticated;
GRANT EXECUTE ON FUNCTION public.checkout_guest_delivery(uuid,text,jsonb,numeric,text,text,uuid,text,text) TO anon;

-- The canonical invoice core does not copy the prepaid cart method. Preserve
-- it for guest dispatch only, before the invoice is posted.
CREATE FUNCTION private.attach_guest_delivery_payment_method() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.fulfillment_mode='dispatch' AND EXISTS(
 SELECT 1 FROM private.guest_delivery_details d JOIN public.commerce_orders o ON o.id=d.order_id WHERE o.cart_id=NEW.cart_id
 ) THEN NEW.delivery_payment_method:='prepay'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.attach_guest_delivery_payment_method() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER guest_delivery_payment_method_on_invoice BEFORE INSERT ON public.sales_invoices FOR EACH ROW EXECUTE FUNCTION private.attach_guest_delivery_payment_method();

-- Existing picking and delivery-note workflow creates the real job. Bind the
-- immutable guest address when that job is created; assigned driver clients
-- already display job notes. No anonymous access to addresses or jobs.
CREATE FUNCTION private.attach_guest_delivery_address() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE d private.guest_delivery_details%ROWTYPE;
BEGIN
 SELECT gd.* INTO d FROM private.guest_delivery_details gd JOIN public.commerce_orders o ON o.id=gd.order_id
 JOIN public.delivery_notes dn ON dn.sales_invoice_id=o.sales_invoice_id WHERE dn.id=NEW.delivery_note_id;
 IF FOUND THEN NEW.notes:=concat_ws(E'\n',nullif(NEW.notes,''),'Guest delivery: '||d.line1||CASE WHEN d.line2<>'' THEN ', '||d.line2 ELSE '' END||', '||d.city||', Zimbabwe'); END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.attach_guest_delivery_address() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER guest_delivery_address_on_job BEFORE INSERT ON public.delivery_jobs FOR EACH ROW EXECUTE FUNCTION private.attach_guest_delivery_address();
NOTIFY pgrst,'reload schema';
