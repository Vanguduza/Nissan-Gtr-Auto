-- Allow storefront and POS carts to retry checkout cleanly after a verified
-- terminal payment failure (where gtr_release_failed_paynow_reservation clears
-- pos_carts.checkout_order_id while leaving the order in state='payment_failed',
-- which still participates in commerce_orders_one_live_cart_uidx).
--
-- Also recognize Paynow initiation 'Rejected' as terminal-unpaid alongside
-- 'failed' and 'cancelled', while still blocking retry/expiry whenever any
-- payment intent or provider session remains unresolved or settled.

CREATE OR REPLACE FUNCTION private.commerce_order_is_terminal_unpaid(p_order_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  r public.commerce_orders%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.commerce_orders WHERE id = p_order_id;
  IF NOT FOUND OR r.settled_payment_entry_id IS NOT NULL OR r.finalized_at IS NOT NULL THEN
    RETURN false;
  END IF;

  RETURN (
    CASE
      WHEN r.active_payment_provider IS NULL AND r.active_payment_intent_id IS NULL
        THEN r.state IN ('awaiting_payment','payment_failed')
      WHEN r.active_payment_provider = 'paynow' THEN EXISTS (
        SELECT 1 FROM public.paynow_payment_intents i
        WHERE i.id = r.active_payment_intent_id
          AND i.commerce_order_id = r.id
          AND i.status IN ('failed','cancelled')
          AND i.payment_entry_id IS NULL
      )
      WHEN r.active_payment_provider = 'ecocash' THEN EXISTS (
        SELECT 1 FROM public.ecocash_payment_intents i
        WHERE i.id = r.active_payment_intent_id
          AND i.commerce_order_id = r.id
          AND i.status IN ('failed','cancelled')
          AND i.payment_entry_id IS NULL
      )
      WHEN r.active_payment_provider = 'contipay' THEN EXISTS (
        SELECT 1 FROM public.contipay_payment_intents i
        WHERE i.id = r.active_payment_intent_id
          AND i.commerce_order_id = r.id
          AND i.status IN ('failed','cancelled')
          AND i.payment_entry_id IS NULL
      )
      WHEN r.active_payment_provider = 'card_terminal' THEN EXISTS (
        SELECT 1 FROM public.pos_card_terminal_attempts i
        WHERE i.id = r.active_payment_intent_id
          AND i.commerce_order_id = r.id
          AND i.status IN ('declined','failed','cancelled')
          AND i.payment_entry_id IS NULL
      )
      ELSE false
    END
    AND NOT EXISTS (
      SELECT 1 FROM public.pos_split_payment_sessions s
      WHERE s.commerce_order_id = r.id
        AND s.status NOT IN ('settled','cancelled')
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.paynow_payment_intents i
      LEFT JOIN public.paynow_provider_sessions p ON p.intent_id = i.id
      WHERE i.commerce_order_id = r.id
        AND (
          i.status NOT IN ('failed','cancelled')
          OR i.payment_entry_id IS NOT NULL
          OR (
            p.intent_id IS NOT NULL
            AND (
              p.state IS DISTINCT FROM 'terminal'
              OR COALESCE(lower(btrim(p.last_status)), '') NOT IN ('failed','cancelled','rejected')
            )
          )
        )
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.ecocash_payment_intents i
      WHERE i.commerce_order_id = r.id
        AND (i.status NOT IN ('failed','cancelled') OR i.payment_entry_id IS NOT NULL)
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.contipay_payment_intents i
      WHERE i.commerce_order_id = r.id
        AND (i.status NOT IN ('failed','cancelled') OR i.payment_entry_id IS NOT NULL)
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.pos_card_terminal_attempts i
      WHERE i.commerce_order_id = r.id
        AND (i.status NOT IN ('declined','failed','cancelled') OR i.payment_entry_id IS NOT NULL)
    )
  );
END;
$$;
REVOKE ALL ON FUNCTION private.commerce_order_is_terminal_unpaid(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.expire_commerce_checkouts_internal()
RETURNS integer
LANGUAGE plpgsql
SET search_path TO ''
AS $$
DECLARE
  r record;
  v_count integer := 0;
  v_held integer := 0;
BEGIN
  FOR r IN
    SELECT o.id
    FROM public.commerce_orders o
    WHERE o.state IN ('awaiting_payment','payment_processing','payment_failed')
      AND o.reservation_expires_at <= now()
      AND o.settled_payment_entry_id IS NULL
      AND o.finalized_at IS NULL
    FOR UPDATE OF o SKIP LOCKED
  LOOP
    IF private.commerce_order_is_terminal_unpaid(r.id) IS DISTINCT FROM true THEN
      v_held := v_held + 1;
      CONTINUE;
    END IF;
    PERFORM private.release_commerce_order(r.id, 'payment_expired', 'reservation TTL expired; no unresolved or captured payment');
    v_count := v_count + 1;
  END LOOP;
  RAISE NOTICE 'commerce expiry: released %, held for payment reconciliation %', v_count, v_held;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION private.expire_commerce_checkouts_internal() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.prepare_storefront_checkout_for_customer(
  p_customer_id uuid,
  p_cart_id uuid,
  p_checkout_request_id uuid,
  p_reservation_ttl interval
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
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
        IF private.commerce_order_is_terminal_unpaid(v_order.id) THEN
          PERFORM private.release_commerce_order(v_order.id,'payment_expired','reservation TTL expired before retry');
          SELECT * INTO v_cart FROM public.pos_carts WHERE id=p_cart_id FOR UPDATE;
        ELSE
          RAISE EXCEPTION 'a previous payment for this cart is still pending confirmation; review your orders before retrying';
        END IF;
      END IF;
    END IF;
  END IF;

  -- Clean up any detached terminal-unpaid orders blocking commerce_orders_one_live_cart_uidx.
  FOR v_order IN
    SELECT *
    FROM public.commerce_orders
    WHERE cart_id = p_cart_id
      AND finalized_at IS NULL
      AND state NOT IN ('payment_expired','cancelled','refunded','returned')
    FOR UPDATE
  LOOP
    IF v_order.settled_payment_entry_id IS NULL
       AND v_order.state IN ('awaiting_payment','payment_processing','payment_failed')
       AND (
         (v_order.state = 'payment_failed' AND v_cart.checkout_order_id IS DISTINCT FROM v_order.id)
         OR (v_order.reservation_expires_at IS NOT NULL AND v_order.reservation_expires_at <= now())
       )
       AND private.commerce_order_is_terminal_unpaid(v_order.id)
    THEN
      PERFORM private.release_commerce_order(
        v_order.id,
        CASE
          WHEN v_order.reservation_expires_at IS NOT NULL AND v_order.reservation_expires_at <= now()
            THEN 'payment_expired'::public.commerce_order_state
          ELSE 'cancelled'::public.commerce_order_state
        END,
        'superseded by new checkout attempt after payment failure'
      );
    ELSE
      RAISE EXCEPTION 'a previous payment for this cart is still pending confirmation; review your orders before retrying';
    END IF;
  END LOOP;
  SELECT * INTO v_cart FROM public.pos_carts WHERE id = p_cart_id FOR UPDATE;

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

CREATE OR REPLACE FUNCTION public.prepare_pos_commerce_checkout(
  p_cart_id uuid,
  p_checkout_request_id uuid,
  p_reservation_ttl interval DEFAULT '00:20:00'::interval
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  c public.pos_carts%ROWTYPE;
  o public.commerce_orders%ROWTYPE;
  v_order uuid;
  v_customer uuid;
  r record;
  v_available numeric;
  v_existing uuid;
  s public.pos_till_sessions%ROWTYPE;
BEGIN
  PERFORM public._require_sales_staff();
  IF p_checkout_request_id IS NULL THEN RAISE EXCEPTION 'checkout_request_id required'; END IF;
  IF p_reservation_ttl IS NULL OR p_reservation_ttl < interval '2 minutes' OR p_reservation_ttl > interval '60 minutes' THEN
    RAISE EXCEPTION 'reservation TTL must be between 2 and 60 minutes';
  END IF;
  SELECT * INTO c FROM public.pos_carts WHERE id = p_cart_id FOR UPDATE;
  IF NOT FOUND OR c.status <> 'open' THEN RAISE EXCEPTION 'open POS cart required'; END IF;
  IF c.created_by IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'POS cart belongs to another operator'; END IF;
  IF c.till_session_id IS NULL THEN RAISE EXCEPTION 'open till session required before payment'; END IF;
  SELECT * INTO s FROM public.pos_till_sessions WHERE id = c.till_session_id FOR UPDATE;
  IF NOT FOUND OR s.status <> 'open' OR s.operator_user_id <> auth.uid() OR s.warehouse_id <> c.warehouse_id THEN
    RAISE EXCEPTION 'active operator till session at cart warehouse required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.pos_cart_lines WHERE cart_id = p_cart_id) THEN RAISE EXCEPTION 'cart has no lines'; END IF;
  IF c.checkout_order_id IS NOT NULL THEN
    SELECT * INTO o FROM public.commerce_orders WHERE id = c.checkout_order_id FOR UPDATE;
    IF FOUND AND o.finalized_at IS NULL AND o.state IN ('awaiting_payment','payment_processing','payment_failed') AND o.reservation_expires_at > now() THEN
      RETURN o.id;
    END IF;
    IF FOUND AND o.finalized_at IS NULL AND o.state IN ('awaiting_payment','payment_processing','payment_failed') THEN
      IF private.commerce_order_is_terminal_unpaid(o.id) THEN
        PERFORM private.release_commerce_order(o.id, 'payment_expired', 'POS checkout reservation expired before retry');
      ELSE
        RAISE EXCEPTION 'a previous payment for this cart is still pending confirmation; review your orders before retrying';
      END IF;
    END IF;
    SELECT * INTO c FROM public.pos_carts WHERE id = p_cart_id FOR UPDATE;
  END IF;

  -- Clean up any detached terminal-unpaid orders blocking commerce_orders_one_live_cart_uidx.
  FOR o IN
    SELECT *
    FROM public.commerce_orders
    WHERE cart_id = p_cart_id
      AND finalized_at IS NULL
      AND state NOT IN ('payment_expired','cancelled','refunded','returned')
    FOR UPDATE
  LOOP
    IF o.settled_payment_entry_id IS NULL
       AND o.state IN ('awaiting_payment','payment_processing','payment_failed')
       AND (
         (o.state = 'payment_failed' AND c.checkout_order_id IS DISTINCT FROM o.id)
         OR (o.reservation_expires_at IS NOT NULL AND o.reservation_expires_at <= now())
       )
       AND private.commerce_order_is_terminal_unpaid(o.id)
    THEN
      PERFORM private.release_commerce_order(
        o.id,
        CASE
          WHEN o.reservation_expires_at IS NOT NULL AND o.reservation_expires_at <= now()
            THEN 'payment_expired'::public.commerce_order_state
          ELSE 'cancelled'::public.commerce_order_state
        END,
        'superseded by new checkout attempt after payment failure'
      );
    ELSE
      RAISE EXCEPTION 'a previous payment for this cart is still pending confirmation; review your orders before retrying';
    END IF;
  END LOOP;
  SELECT * INTO c FROM public.pos_carts WHERE id = p_cart_id FOR UPDATE;

  SELECT id INTO v_existing FROM public.commerce_orders WHERE checkout_request_id = p_checkout_request_id AND cart_id = p_cart_id;
  IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  v_customer := c.customer_id;
  IF v_customer IS NULL THEN
    v_customer := public.ensure_pos_walkin_customer();
    UPDATE public.pos_carts SET customer_id = v_customer, updated_at = now() WHERE id = p_cart_id;
  END IF;
  INSERT INTO public.commerce_orders(customer_id,cart_id,checkout_request_id,warehouse_id,fulfillment_mode,currency,exchange_rate_applied,subtotal,total,state,checkout_snapshot,reservation_expires_at)
  SELECT v_customer,c.id,p_checkout_request_id,c.warehouse_id,c.fulfillment_mode,c.currency,c.exchange_rate_applied,
    COALESCE(SUM(l.line_total),0),COALESCE(SUM(l.line_total),0),'checkout_pending',
    jsonb_build_object('cart_id',c.id,'till_session_id',c.till_session_id,'customer_id',v_customer,'warehouse_id',c.warehouse_id,'currency',c.currency,'fulfillment_mode',c.fulfillment_mode,
      'lines',COALESCE(jsonb_agg(jsonb_build_object('line_id',l.id,'stock_item_id',l.stock_item_id,'uom_id',l.uom_id,'qty',l.qty,'qty_base',l.qty_base,'unit_price',l.unit_price,'line_total',l.line_total,'is_core_charge',l.is_core_charge) ORDER BY l.created_at),'[]'::jsonb)),
    now()+p_reservation_ttl
  FROM public.pos_cart_lines l WHERE l.cart_id = c.id GROUP BY c.id,c.warehouse_id,c.fulfillment_mode,c.currency,c.exchange_rate_applied,c.till_session_id
  RETURNING id INTO v_order;
  FOR r IN SELECT stock_item_id,SUM(qty_base)::numeric required_qty FROM public.pos_cart_lines WHERE cart_id = p_cart_id AND COALESCE(issues_stock,true)=true AND NOT is_core_charge GROUP BY stock_item_id ORDER BY stock_item_id LOOP
    v_available := public.get_inventory_available_quantity(r.stock_item_id,c.warehouse_id)
      + COALESCE((SELECT SUM(GREATEST(ir.reserved_qty-ir.consumed_qty,0)) FROM public.inventory_reservations ir
          JOIN public.pos_fulfillment_requests fr ON fr.id = ir.pos_fulfillment_request_id
         WHERE fr.cart_id = c.id AND ir.stock_item_id = r.stock_item_id AND ir.warehouse_id = c.warehouse_id
           AND ir.state = 'active' AND (ir.expires_at IS NULL OR ir.expires_at > now())),0);
    IF v_available < r.required_qty THEN
      RAISE EXCEPTION 'insufficient available stock for item % (available %, required %)',r.stock_item_id,v_available,r.required_qty;
    END IF;
    INSERT INTO public.inventory_reservations(commerce_order_id,stock_item_id,warehouse_id,required_qty,reserved_qty,expires_at,state,reservation_reason)
    VALUES(v_order,r.stock_item_id,c.warehouse_id,r.required_qty,r.required_qty,now()+p_reservation_ttl,'active','pos_checkout_payment_hold');
  END LOOP;
  UPDATE public.commerce_orders SET state='awaiting_payment',updated_at=now() WHERE id=v_order;
  UPDATE public.pos_carts SET checkout_locked_at=now(),checkout_order_id=v_order,updated_at=now() WHERE id=p_cart_id;
  PERFORM private.enqueue_commerce_event('commerce:'||v_order::text||':pos-prepared','commerce.checkout_prepared',v_order,jsonb_build_object('cart_id',p_cart_id,'till_session_id',c.till_session_id));
  RETURN v_order;
EXCEPTION WHEN unique_violation THEN
  SELECT id INTO v_existing FROM public.commerce_orders WHERE checkout_request_id = p_checkout_request_id AND cart_id = p_cart_id;
  IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  RAISE;
END;
$$;
REVOKE ALL ON FUNCTION public.prepare_pos_commerce_checkout(uuid,uuid,interval) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.prepare_pos_commerce_checkout(uuid,uuid,interval) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
