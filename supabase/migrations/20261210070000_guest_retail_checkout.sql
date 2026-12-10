-- Guest retail checkout: no auth account, no access to customer tables,
-- no client-supplied prices or settlement. Share the canonical reservation
-- implementation with authenticated checkout; authorization remains in its wrapper.
CREATE FUNCTION private.prepare_storefront_checkout_for_customer(p_customer_id uuid, p_cart_id uuid, p_checkout_request_id uuid, p_reservation_ttl interval)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_cust uuid := p_customer_id;
  v_cart public.pos_carts%ROWTYPE;
  v_order public.commerce_orders%ROWTYPE;
  v_order_id uuid;
  v_existing uuid;
  v_existing_cart uuid;
  v_exp timestamptz;
  v_subtotal numeric;
  v_snapshot jsonb;
  v_line record;
  v_physical numeric;
  v_reserved numeric;
BEGIN
  IF v_cust IS NULL THEN RAISE EXCEPTION 'customer profile required'; END IF;
  IF p_checkout_request_id IS NULL THEN RAISE EXCEPTION 'checkout_request_id required'; END IF;
  IF p_reservation_ttl IS NULL OR p_reservation_ttl < interval '2 minutes' OR p_reservation_ttl > interval '60 minutes' THEN
    RAISE EXCEPTION 'reservation TTL must be between 2 and 60 minutes';
  END IF;

  SELECT id, cart_id INTO v_existing, v_existing_cart
  FROM public.commerce_orders
  WHERE customer_id = v_cust AND checkout_request_id = p_checkout_request_id;

  IF v_existing IS NOT NULL THEN
    IF v_existing_cart IS DISTINCT FROM p_cart_id THEN
      RAISE EXCEPTION 'checkout_request_id already used for a different cart';
    END IF;
    RETURN v_existing;
  END IF;

  SELECT * INTO v_cart
  FROM public.pos_carts
  WHERE id = p_cart_id
  FOR UPDATE;

  IF NOT FOUND OR v_cart.customer_id IS DISTINCT FROM v_cust OR v_cart.channel <> 'storefront' OR v_cart.status <> 'open' THEN
    RAISE EXCEPTION 'owned open storefront cart required';
  END IF;

  IF v_cart.checkout_order_id IS NOT NULL THEN
    SELECT * INTO v_order
    FROM public.commerce_orders
    WHERE id = v_cart.checkout_order_id
    FOR UPDATE;

    IF FOUND THEN
      IF v_order.finalized_at IS NULL
         AND v_order.state IN ('awaiting_payment','payment_processing','payment_failed')
         AND (v_order.reservation_expires_at IS NULL OR v_order.reservation_expires_at > now()) THEN
        RETURN v_order.id;
      END IF;

      IF v_order.finalized_at IS NULL
         AND v_order.settled_payment_entry_id IS NULL
         AND v_order.state IN ('awaiting_payment','payment_processing','payment_failed') THEN
        PERFORM private.release_commerce_order(v_order.id,'payment_expired','reservation TTL expired before retry');
        SELECT * INTO v_cart FROM public.pos_carts WHERE id=p_cart_id FOR UPDATE;
      END IF;
    END IF;
  END IF;

  SELECT COALESCE(SUM(line_total),0) INTO v_subtotal
  FROM public.pos_cart_lines
  WHERE cart_id = p_cart_id;

  IF v_subtotal <= 0 THEN RAISE EXCEPTION 'cart must contain a payable item'; END IF;

  SELECT jsonb_build_object(
    'schema_version',1,
    'cart_id',v_cart.id,
    'customer_id',v_cart.customer_id,
    'warehouse_id',v_cart.warehouse_id,
    'currency',v_cart.currency,
    'exchange_rate_applied',v_cart.exchange_rate_applied,
    'fulfillment_mode',v_cart.fulfillment_mode,
    'subtotal',v_subtotal,
    'total',v_subtotal,
    'captured_at',now(),
    'lines',COALESCE(jsonb_agg(jsonb_build_object(
      'line_id',l.id,
      'stock_item_id',l.stock_item_id,
      'uom_id',l.uom_id,
      'qty',l.qty,
      'qty_base',l.qty_base,
      'unit_price',l.unit_price,
      'line_total',l.line_total,
      'is_core_charge',l.is_core_charge,
      'issues_stock',l.issues_stock,
      'kit_id',l.kit_id,
      'kit_line_kind',l.kit_line_kind
    ) ORDER BY l.created_at,l.id),'[]'::jsonb)
  ) INTO v_snapshot
  FROM public.pos_cart_lines l
  WHERE l.cart_id=p_cart_id;

  v_exp := now() + p_reservation_ttl;

  INSERT INTO public.commerce_orders(
    customer_id,cart_id,checkout_request_id,warehouse_id,fulfillment_mode,
    currency,exchange_rate_applied,subtotal,total,state,checkout_snapshot,reservation_expires_at
  ) VALUES(
    v_cust,p_cart_id,p_checkout_request_id,v_cart.warehouse_id,v_cart.fulfillment_mode,
    v_cart.currency,v_cart.exchange_rate_applied,v_subtotal,v_subtotal,'checkout_pending',v_snapshot,v_exp
  ) RETURNING id INTO v_order_id;

  FOR v_line IN
    SELECT stock_item_id,SUM(qty_base)::numeric required_qty
    FROM public.pos_cart_lines
    WHERE cart_id=p_cart_id AND COALESCE(issues_stock,true)=true AND is_core_charge=false
    GROUP BY stock_item_id
    ORDER BY stock_item_id
  LOOP
    SELECT quantity INTO v_physical
    FROM public.stock_levels
    WHERE stock_item_id=v_line.stock_item_id AND warehouse_id=v_cart.warehouse_id
    FOR UPDATE;
    v_physical := COALESCE(v_physical,0);

    SELECT COALESCE(SUM(GREATEST(r.reserved_qty-r.consumed_qty,0)),0)
    INTO v_reserved
    FROM public.inventory_reservations r
    WHERE r.stock_item_id=v_line.stock_item_id
      AND r.warehouse_id=v_cart.warehouse_id
      AND r.state IN ('active','allocated')
      AND (r.state='allocated' OR r.expires_at>now());

    IF v_physical-v_reserved < v_line.required_qty THEN
      RAISE EXCEPTION 'insufficient available stock for item %: physical %, reserved %, required %',
        v_line.stock_item_id,v_physical,v_reserved,v_line.required_qty;
    END IF;

    INSERT INTO public.inventory_reservations(
      commerce_order_id,stock_item_id,warehouse_id,required_qty,reserved_qty,
      expires_at,state,reservation_reason
    ) VALUES(
      v_order_id,v_line.stock_item_id,v_cart.warehouse_id,v_line.required_qty,v_line.required_qty,
      v_exp,'active','checkout_payment_hold'
    );
  END LOOP;

  UPDATE public.commerce_orders SET state='awaiting_payment',updated_at=now() WHERE id=v_order_id;
  UPDATE public.pos_carts SET checkout_locked_at=now(),checkout_order_id=v_order_id,updated_at=now() WHERE id=p_cart_id;

  PERFORM private.enqueue_commerce_event(
    'commerce:'||v_order_id::text||':prepared',
    'commerce.checkout_prepared',
    v_order_id,
    jsonb_build_object('cart_id',p_cart_id,'expires_at',v_exp,'total',v_subtotal)
  );

  RETURN v_order_id;
EXCEPTION WHEN unique_violation THEN
  SELECT id, cart_id INTO v_existing, v_existing_cart
  FROM public.commerce_orders
  WHERE customer_id=v_cust AND checkout_request_id=p_checkout_request_id;

  IF v_existing IS NOT NULL THEN
    IF v_existing_cart IS DISTINCT FROM p_cart_id THEN
      RAISE EXCEPTION 'checkout_request_id already used for a different cart';
    END IF;
    RETURN v_existing;
  END IF;
  RAISE;
END;
$$;
REVOKE ALL ON FUNCTION private.prepare_storefront_checkout_for_customer(uuid,uuid,uuid,interval) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.prepare_customer_checkout(p_cart_id uuid, p_checkout_request_id uuid, p_reservation_ttl interval DEFAULT interval '20 minutes')
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN private.prepare_storefront_checkout_for_customer(public._current_customer_id(),p_cart_id,p_checkout_request_id,p_reservation_ttl);
END; $$;

CREATE TABLE private.guest_checkout_requests (
  request_id uuid PRIMARY KEY,
  token_hash bytea NOT NULL,
  phone_hash bytea NOT NULL,
  order_id uuid NOT NULL UNIQUE REFERENCES public.commerce_orders(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.guest_checkout_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.guest_checkout_requests FROM PUBLIC, anon, authenticated;

-- Quote only public, individually stocked retail products in the MAIN warehouse.
-- Stock on hand is not a reservation; final checkout revalidates under lock.
CREATE FUNCTION private.guest_retail_quote(p_lines jsonb) RETURNS jsonb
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
    JOIN public.warehouses w ON w.code='MAIN' AND w.is_active AND NOT w.is_quarantine
    JOIN public.stock_levels sl ON sl.warehouse_id=w.id AND sl.stock_item_id=si.id
    WHERE NOT EXISTS(SELECT 1 FROM public.item_kits k WHERE k.stock_item_id=si.id AND k.is_active AND k.sell_mode='explode');
    IF NOT FOUND OR v_item.base_uom_id IS NULL OR v_item.available < v_qty THEN RAISE EXCEPTION 'One or more products are unavailable for guest checkout at the main store'; END IF;
    v_price := round(CASE v_item.discount_kind WHEN 'percent' THEN v_item.unit_price * (1-least(greatest(v_item.discount_value,0),100)/100) WHEN 'amount' THEN greatest(v_item.unit_price-greatest(v_item.discount_value,0),0) ELSE v_item.unit_price END,4);
    v_core := coalesce(v_item.core_charge,0);
    IF v_price <= 0 THEN RAISE EXCEPTION 'Product price unavailable'; END IF;
    v_line := round(v_price*v_qty,2)+round(v_core*v_qty,2);
    v_rows := v_rows || jsonb_build_array(jsonb_build_object('id',v_id,'title',v_item.title,'qty',v_qty,'unit_price',v_price,'core_charge',v_core,'line_total',v_line));
    v_total := v_total+v_line;
  END LOOP;
  RETURN jsonb_build_object('lines',v_rows,'total',v_total,'currency','USD');
END; $$;
REVOKE ALL ON FUNCTION private.guest_retail_quote(jsonb) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.quote_guest_cart(p_lines jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$ SELECT private.guest_retail_quote(p_lines); $$;
REVOKE ALL ON FUNCTION public.quote_guest_cart(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.quote_guest_cart(jsonb) TO anon,authenticated;

CREATE FUNCTION public.guest_checkout_status(p_request_id uuid,p_token text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT jsonb_build_object('order_id',o.id,'reference',c.document_number,'state',o.state,'total',o.total,'expires_at',o.reservation_expires_at)
 FROM private.guest_checkout_requests g JOIN public.commerce_orders o ON o.id=g.order_id JOIN public.pos_carts c ON c.id=o.cart_id
 WHERE g.request_id=p_request_id AND length(p_token)=64 AND g.token_hash=sha256(convert_to(p_token,'UTF8'));
$$;
REVOKE ALL ON FUNCTION public.guest_checkout_status(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.guest_checkout_status(uuid,text) TO anon,authenticated;

CREATE FUNCTION public.checkout_guest_cart(p_request_id uuid,p_token text,p_lines jsonb,p_expected_total numeric,p_name text,p_phone text) RETURNS jsonb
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
  SELECT id INTO STRICT v_warehouse FROM public.warehouses WHERE code='MAIN' AND is_active AND NOT is_quarantine;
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
REVOKE ALL ON FUNCTION public.checkout_guest_cart(uuid,text,jsonb,numeric,text,text) FROM PUBLIC,authenticated;
GRANT EXECUTE ON FUNCTION public.checkout_guest_cart(uuid,text,jsonb,numeric,text,text) TO anon;
NOTIFY pgrst, 'reload schema';
