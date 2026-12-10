-- Resolve the guest cart against an actual single saleable warehouse. MAIN
-- remains preferred, but storefloor stock is not excluded. Never expose
-- internal warehouse IDs or split a reservation across unquoted locations.
CREATE FUNCTION private.guest_retail_quote_at_warehouse(p_lines jsonb,p_warehouse uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb; v_id uuid; v_qty integer; v_item record; v_price numeric; v_core numeric;
  v_rows jsonb := '[]'::jsonb; v_total numeric := 0; v_units integer := 0; v_line numeric;
BEGIN
  IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'Add 1–20 products to checkout'; END IF;
  FOR v IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    IF jsonb_typeof(v) IS DISTINCT FROM 'object' OR coalesce(v->>'id','') !~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
      OR coalesce(v->>'qty','') !~ '^[1-9][0-9]?$' THEN RAISE EXCEPTION 'Invalid product or quantity'; END IF;
    v_id := (v->>'id')::uuid; v_qty := (v->>'qty')::integer; v_units := v_units+v_qty;
    IF v_qty > 10 OR v_units > 30 OR EXISTS(SELECT 1 FROM jsonb_array_elements(v_rows) x WHERE x->>'id'=v_id::text) THEN RAISE EXCEPTION 'Guest cart quantity limit or duplicate item'; END IF;
    SELECT p.title, p.discount_kind, p.discount_value, pli.unit_price, pli.core_charge,
      si.base_uom_id, sl.quantity - coalesce((SELECT sum(greatest(r.reserved_qty-r.consumed_qty,0)) FROM public.inventory_reservations r
        WHERE r.stock_item_id=v_id AND r.warehouse_id=w.id AND r.state IN ('active','allocated') AND (r.state='allocated' OR r.expires_at>now())),0) AS available
    INTO v_item
    FROM public.list_public_storefront_products(p_id=>v_id) p
    JOIN public.stock_items si ON si.id=p.stock_item_id
    JOIN public.price_list_items pli ON pli.stock_item_id=si.id
    JOIN public.price_lists pl ON pl.id=pli.price_list_id AND pl.code='RETAIL' AND pl.is_active AND pl.currency='USD'
    JOIN public.warehouses w ON w.id=p_warehouse AND w.is_active AND NOT w.is_quarantine
    JOIN public.stock_levels sl ON sl.warehouse_id=w.id AND sl.stock_item_id=si.id
    WHERE NOT EXISTS(SELECT 1 FROM public.item_kits k WHERE k.stock_item_id=si.id AND k.is_active AND k.sell_mode='explode');
    IF NOT FOUND OR v_item.base_uom_id IS NULL OR v_item.available < v_qty THEN RAISE EXCEPTION 'One or more products are unavailable at this collection warehouse'; END IF;
    v_price := round(CASE v_item.discount_kind WHEN 'percent' THEN v_item.unit_price * (1-least(greatest(v_item.discount_value,0),100)/100) WHEN 'amount' THEN greatest(v_item.unit_price-greatest(v_item.discount_value,0),0) ELSE v_item.unit_price END,4);
    v_core := coalesce(v_item.core_charge,0);
    IF v_price <= 0 THEN RAISE EXCEPTION 'Product price unavailable'; END IF;
    v_line := round(v_price*v_qty,2)+round(v_core*v_qty,2);
    v_rows := v_rows || jsonb_build_array(jsonb_build_object('id',v_id,'title',v_item.title,'qty',v_qty,'unit_price',v_price,'core_charge',v_core,'line_total',v_line));
    v_total := v_total+v_line;
  END LOOP;
  RETURN jsonb_build_object('lines',v_rows,'total',v_total,'currency','USD');
END; $$;
REVOKE ALL ON FUNCTION private.guest_retail_quote_at_warehouse(jsonb,uuid) FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION private.guest_retail_quote(p_lines jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE w record; q jsonb;
BEGIN
 FOR w IN SELECT id,name FROM public.warehouses WHERE is_active AND NOT is_quarantine ORDER BY (code='MAIN') DESC,code,id LOOP
  BEGIN
   q:=private.guest_retail_quote_at_warehouse(p_lines,w.id);
   RETURN q||jsonb_build_object('warehouse_id',w.id,'pickup_location',w.name);
  EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'One or more products are unavailable at this collection warehouse' THEN RAISE; END IF;
  END;
 END LOOP;
 RAISE EXCEPTION 'Your cart is not available together at one collection location. Contact the parts counter.';
END; $$;
CREATE OR REPLACE FUNCTION public.quote_guest_cart(p_lines jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$ SELECT private.guest_retail_quote(p_lines)-'warehouse_id'; $$;
CREATE OR REPLACE FUNCTION public.guest_checkout_status(p_request_id uuid,p_token text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT jsonb_build_object('order_id',o.id,'reference',c.document_number,'state',o.state,'total',o.total,'expires_at',o.reservation_expires_at,'pickup_location',w.name)
 FROM private.guest_checkout_requests g JOIN public.commerce_orders o ON o.id=g.order_id JOIN public.pos_carts c ON c.id=o.cart_id JOIN public.warehouses w ON w.id=o.warehouse_id
 WHERE g.request_id=p_request_id AND length(p_token)=64 AND g.token_hash=sha256(convert_to(p_token,'UTF8'));
$$;
CREATE OR REPLACE FUNCTION public.checkout_guest_cart(p_request_id uuid,p_token text,p_lines jsonb,p_expected_total numeric,p_name text,p_phone text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_quote jsonb; v_line jsonb; v_cust uuid; v_cart uuid; v_order uuid; v_warehouse uuid;
  v_retail uuid; v_uom uuid; v_line_id uuid; v_existing jsonb; v_phone_hash bytea;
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
  v_quote:=private.guest_retail_quote(p_lines);
  IF p_expected_total IS DISTINCT FROM (v_quote->>'total')::numeric THEN RAISE EXCEPTION 'Price changed. Review the refreshed cart before placing the order.'; END IF;
  v_warehouse:=(v_quote->>'warehouse_id')::uuid;
  SELECT id INTO STRICT v_retail FROM public.price_lists WHERE code='RETAIL' AND is_active AND currency='USD';
  -- Separate walk-in retail identity; never bind by phone to an existing account.
  INSERT INTO public.customers(display_name,phone_e164,price_list_id,currency,credit_limit,marketing_opt_in,sms_receipts,email_receipts,whatsapp_receipts)
    VALUES(trim(p_name),p_phone,v_retail,'USD',0,false,false,false,false) RETURNING id INTO v_cust;
  INSERT INTO public.pos_carts(document_number,customer_id,warehouse_id,currency,exchange_rate_applied,fulfillment_mode,channel)
    VALUES(public.next_series_value('CART-'),v_cust,v_warehouse,'USD',1,'immediate','storefront') RETURNING id INTO v_cart;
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
  v_order:=private.prepare_storefront_checkout_for_customer(v_cust,v_cart,p_request_id,interval '20 minutes');
  INSERT INTO private.guest_checkout_requests(request_id,token_hash,phone_hash,order_id)
    VALUES(p_request_id,sha256(convert_to(p_token,'UTF8')),v_phone_hash,v_order);
  RETURN public.guest_checkout_status(p_request_id,p_token);
END; $$;

NOTIFY pgrst,'reload schema';
