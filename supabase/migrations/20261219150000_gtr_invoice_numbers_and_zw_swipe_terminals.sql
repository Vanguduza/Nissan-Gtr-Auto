-- Simplify invoice and commerce order numbers to gtrXXXXXX (6-digit zero-padded),
-- expose order processing metadata and Pay-on-Delivery option for guest delivery,
-- and support paired standalone Zimbabwe bank swipe machines (zw_paired_terminal_v1)
-- alongside Android SmartPOS Intent terminals (android_intent_v1).

BEGIN;

-- 1) Ensure 'gtr' naming series exists with 6-digit padding (gtr000001, gtr000002, ...).
INSERT INTO public.naming_series (prefix, current_value, pad_length)
VALUES (
  'gtr',
  GREATEST(
    COALESCE((SELECT current_value FROM public.naming_series WHERE prefix = 'SINV-'), 0),
    COALESCE((
      SELECT MAX((substring(document_number FROM '^gtr([0-9]+)$'))::bigint)
      FROM public.sales_invoices
      WHERE document_number ~ '^gtr[0-9]+$'
    ), 0)
  ),
  6
)
ON CONFLICT (prefix) DO UPDATE
SET pad_length = 6,
    current_value = GREATEST(public.naming_series.current_value, EXCLUDED.current_value),
    updated_at = now();

-- 2) Add document_number column to public.commerce_orders and backfill existing rows.
ALTER TABLE public.commerce_orders
  ADD COLUMN IF NOT EXISTS document_number text;

CREATE UNIQUE INDEX IF NOT EXISTS commerce_orders_document_number_uidx
  ON public.commerce_orders (document_number)
  WHERE document_number IS NOT NULL;

DO $$
DECLARE
  v_row RECORD;
  v_inv_doc TEXT;
BEGIN
  FOR v_row IN
    SELECT id, sales_invoice_id
    FROM public.commerce_orders
    WHERE document_number IS NULL
    ORDER BY created_at, id
  LOOP
    v_inv_doc := NULL;
    IF v_row.sales_invoice_id IS NOT NULL THEN
      SELECT si.document_number INTO v_inv_doc
      FROM public.sales_invoices si
      WHERE si.id = v_row.sales_invoice_id
        AND si.document_number ~ '^gtr[0-9]{6,}$';
    END IF;
    UPDATE public.commerce_orders
    SET document_number = COALESCE(v_inv_doc, public.next_series_value('gtr')),
        updated_at = now()
    WHERE id = v_row.id
      AND document_number IS NULL;
  END LOOP;
END $$;

-- 3) Assign gtrXXXXXX when preparing storefront or POS commerce orders.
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
AS $function$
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
    document_number,customer_id,cart_id,checkout_request_id,warehouse_id,fulfillment_mode,
    currency,exchange_rate_applied,subtotal,total,state,checkout_snapshot,reservation_expires_at
  ) VALUES(
    public.next_series_value('gtr'),v_cust,p_cart_id,p_checkout_request_id,v_cart.warehouse_id,v_cart.fulfillment_mode,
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
$function$;

CREATE OR REPLACE FUNCTION public.prepare_pos_commerce_checkout(
  p_cart_id uuid,
  p_checkout_request_id uuid,
  p_reservation_ttl interval DEFAULT '00:20:00'::interval
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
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
  INSERT INTO public.commerce_orders(document_number,customer_id,cart_id,checkout_request_id,warehouse_id,fulfillment_mode,currency,exchange_rate_applied,subtotal,total,state,checkout_snapshot,reservation_expires_at)
  SELECT public.next_series_value('gtr'),v_customer,c.id,p_checkout_request_id,c.warehouse_id,c.fulfillment_mode,c.currency,c.exchange_rate_applied,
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
$function$;

-- 4) Reuse commerce_orders.document_number or generate gtrXXXXXX in all three invoice insert branches.
CREATE OR REPLACE FUNCTION public._checkout_pos_cart_core(
  p_cart_id uuid,
  p_receipt_email text DEFAULT NULL::text,
  p_receipt_whatsapp_e164 text DEFAULT NULL::text,
  p_receipt_phone_e164 text DEFAULT NULL::text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_cart public.pos_carts%ROWTYPE;
  v_cust public.customers%ROWTYPE;
  v_inv UUID;
  v_line RECORD;
  v_subtotal NUMERIC := 0;
  v_total NUMERIC := 0;
  v_journal UUID;
  v_lines JSONB := '[]'::jsonb;
  v_rev NUMERIC := 0;
  v_core NUMERIC := 0;
  v_cogs NUMERIC := 0;
  v_unit_cost NUMERIC;
  v_large NUMERIC := 1000;
  v_fulfill public.fulfillment_mode;
  v_qty_fulfilled NUMERIC;
  v_inv_line_id UUID;
  v_parent_inv UUID;
  v_cart_to_inv JSONB := '{}'::jsonb;
  v_issues BOOLEAN;
  v_email TEXT;
  v_wa TEXT;
  v_phone TEXT;
  v_bound UUID;
  v_order_id UUID;
  v_doc_number TEXT;
BEGIN
  PERFORM public._require_cart_mutate(p_cart_id);
  SELECT * INTO v_cart FROM public.pos_carts WHERE id = p_cart_id FOR UPDATE;
  IF NOT FOUND OR v_cart.status <> 'open' THEN
    RAISE EXCEPTION 'open cart not found';
  END IF;

  v_fulfill := COALESCE(v_cart.fulfillment_mode, 'immediate');

  v_email := public._normalize_receipt_email(p_receipt_email);
  v_wa := public._normalize_e164(p_receipt_whatsapp_e164);
  v_phone := public._normalize_e164(p_receipt_phone_e164);

  -- Best-effort bind when cart has no customer yet (walk-in -> registered/trade).
  IF v_cart.customer_id IS NULL THEN
    v_bound := public.resolve_customer_for_receipt_contacts(v_email, v_wa, v_phone);
    IF v_bound IS NOT NULL THEN
      UPDATE public.pos_carts
      SET customer_id = v_bound, updated_at = now()
      WHERE id = p_cart_id;
      v_cart.customer_id := v_bound;
    END IF;
  END IF;

  IF v_cart.customer_id IS NOT NULL THEN
    SELECT * INTO v_cust FROM public.customers WHERE id = v_cart.customer_id;
  END IF;

  -- Invoice contacts: till capture overrides, else customer profile.
  v_email := COALESCE(v_email, public._normalize_receipt_email(v_cust.email));
  v_wa := COALESCE(v_wa, public._normalize_e164(v_cust.whatsapp_e164));
  v_phone := COALESCE(
    v_phone,
    public._normalize_e164(v_cust.phone_e164),
    v_wa
  );
  v_wa := COALESCE(v_wa, v_phone);

  -- Carry over the commerce order's gtrXXXXXX number when finalizing an existing order.
  v_order_id := COALESCE(
    NULLIF(current_setting('app.commerce_fulfill_order_id', true), '')::uuid,
    v_cart.checkout_order_id
  );
  IF v_order_id IS NOT NULL THEN
    SELECT co.document_number INTO v_doc_number
    FROM public.commerce_orders co
    WHERE co.id = v_order_id
      AND co.document_number IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.sales_invoices si WHERE si.document_number = co.document_number
      );
  END IF;
  v_doc_number := COALESCE(v_doc_number, public.next_series_value('gtr'));

  IF v_cart.customer_id IS NOT NULL THEN
    IF v_cust.credit_hold THEN
      INSERT INTO public.sales_invoices (
        doc_type, status, document_number, customer_id, warehouse_id, currency,
        exchange_rate_applied, cart_id, fulfillment_mode,
        customer_phone_e164, customer_email, customer_whatsapp_e164
      )
      VALUES (
        'invoice', 'on_hold', v_doc_number, v_cart.customer_id, v_cart.warehouse_id, v_cart.currency,
        v_cart.exchange_rate_applied, p_cart_id, v_fulfill,
        v_phone, v_email, v_wa
      )
      RETURNING id INTO v_inv;

      PERFORM public.emit_domain_event(
        'order_on_hold',
        'invoice:hold:' || v_inv::text,
        jsonb_build_object('invoice_id', v_inv, 'reason', 'credit_hold')
      );
      RETURN v_inv;
    END IF;
  END IF;

  SELECT COALESCE(SUM(line_total), 0) INTO v_subtotal
  FROM public.pos_cart_lines WHERE cart_id = p_cart_id;
  v_total := v_subtotal;

  IF v_cart.customer_id IS NOT NULL
     AND v_cust.credit_limit > 0
     AND (v_cust.open_balance + v_total) > v_cust.credit_limit THEN
    INSERT INTO public.sales_invoices (
      doc_type, status, document_number, customer_id, warehouse_id, currency,
      exchange_rate_applied, cart_id, subtotal, total, fulfillment_mode,
      customer_phone_e164, customer_email, customer_whatsapp_e164
    )
    VALUES (
      'invoice', 'on_hold', v_doc_number, v_cart.customer_id, v_cart.warehouse_id, v_cart.currency,
      v_cart.exchange_rate_applied, p_cart_id, v_subtotal, v_total, v_fulfill,
      v_phone, v_email, v_wa
    )
    RETURNING id INTO v_inv;

    PERFORM public.emit_domain_event(
      'order_on_hold',
      'invoice:limit:' || v_inv::text,
      jsonb_build_object('invoice_id', v_inv, 'reason', 'credit_limit')
    );
    RETURN v_inv;
  END IF;

  INSERT INTO public.sales_invoices (
    doc_type, status, document_number, customer_id, warehouse_id, currency,
    exchange_rate_applied, subtotal, total, cart_id, fulfillment_mode,
    customer_phone_e164, customer_email, customer_whatsapp_e164,
    posted_by, posted_at
  )
  VALUES (
    'invoice', 'draft', v_doc_number,
    v_cart.customer_id, v_cart.warehouse_id, v_cart.currency,
    v_cart.exchange_rate_applied, v_subtotal, v_total, p_cart_id, v_fulfill,
    v_phone, v_email, v_wa,
    auth.uid(), now()
  )
  RETURNING id INTO v_inv;

  PERFORM public.emit_domain_event(
    'order_received',
    'invoice:received:' || v_inv::text,
    jsonb_build_object(
      'invoice_id', v_inv,
      'fulfillment_mode', v_fulfill::text
    )
  );

  FOR v_line IN
    SELECT * FROM public.pos_cart_lines
    WHERE cart_id = p_cart_id
    ORDER BY created_at
  LOOP
    v_issues := COALESCE(v_line.issues_stock, true);

    IF v_line.is_core_charge THEN
      v_qty_fulfilled := 0;
    ELSIF NOT v_issues THEN
      v_qty_fulfilled := v_line.qty_base;
    ELSIF v_fulfill = 'immediate' THEN
      v_qty_fulfilled := v_line.qty_base;
    ELSE
      v_qty_fulfilled := 0;
    END IF;

    v_parent_inv := NULL;
    IF v_line.parent_line_id IS NOT NULL THEN
      v_parent_inv := (v_cart_to_inv ->> v_line.parent_line_id::text)::uuid;
    END IF;

    INSERT INTO public.sales_invoice_lines (
      invoice_id, stock_item_id, parent_line_id, is_core_charge, uom_id,
      qty, qty_base, unit_price, line_total, qty_fulfilled,
      issues_stock, kit_id, kit_line_kind
    )
    VALUES (
      v_inv, v_line.stock_item_id, v_parent_inv, v_line.is_core_charge, v_line.uom_id,
      v_line.qty, v_line.qty_base, v_line.unit_price, v_line.line_total, v_qty_fulfilled,
      v_issues, v_line.kit_id, v_line.kit_line_kind
    )
    RETURNING id INTO v_inv_line_id;

    v_cart_to_inv := v_cart_to_inv || jsonb_build_object(v_line.id::text, v_inv_line_id);

    IF v_line.is_core_charge THEN
      v_core := v_core + v_line.line_total;
    ELSE
      v_rev := v_rev + v_line.line_total;

      IF v_issues AND v_fulfill = 'immediate' THEN
        SELECT unit_cost INTO v_unit_cost
        FROM public.stock_levels
        WHERE stock_item_id = v_line.stock_item_id AND warehouse_id = v_cart.warehouse_id;

        PERFORM public._consume_fifo_batches(
          v_line.stock_item_id, v_cart.warehouse_id, v_line.qty_base
        );
        PERFORM public._adjust_stock_level(
          v_line.stock_item_id, v_cart.warehouse_id, -v_line.qty_base,
          'FIFO', COALESCE(v_unit_cost, 0), v_cart.currency
        );
        v_cogs := v_cogs + COALESCE(v_unit_cost, 0) * v_line.qty_base;
      END IF;
    END IF;
  END LOOP;

  v_lines := jsonb_build_array(
    jsonb_build_object(
      'account_code', CASE WHEN v_cart.customer_id IS NULL THEN '1100' ELSE '1200' END,
      'debit', v_total, 'credit', 0, 'currency', v_cart.currency
    ),
    jsonb_build_object(
      'account_code', '4100',
      'debit', 0, 'credit', v_rev, 'currency', v_cart.currency
    )
  );
  IF v_core > 0 THEN
    v_lines := v_lines || jsonb_build_array(
      jsonb_build_object(
        'account_code', '4200',
        'debit', 0, 'credit', v_core, 'currency', v_cart.currency
      )
    );
  END IF;
  IF v_cogs > 0 THEN
    v_lines := v_lines || jsonb_build_array(
      jsonb_build_object(
        'account_code', '5100',
        'debit', round(v_cogs, 2), 'credit', 0, 'currency', v_cart.currency
      ),
      jsonb_build_object(
        'account_code', '1300',
        'debit', 0, 'credit', round(v_cogs, 2), 'currency', v_cart.currency
      )
    );
  END IF;

  v_journal := public.post_journal_entry(
    CURRENT_DATE,
    format('Sale %s', (SELECT document_number FROM public.sales_invoices WHERE id = v_inv)),
    v_cart.currency,
    v_cart.exchange_rate_applied,
    v_lines
  );

  UPDATE public.sales_invoices
  SET status = 'posted', journal_entry_id = v_journal, posted_at = now()
  WHERE id = v_inv;

  UPDATE public.pos_carts SET status = 'checked_out', updated_at = now() WHERE id = p_cart_id;

  -- Close any companion sessions on checkout
  UPDATE public.pos_scan_sessions
  SET status = 'revoked', revoked_at = now(), updated_at = now()
  WHERE cart_id = p_cart_id AND status IN ('open', 'claimed');

  IF v_cart.customer_id IS NOT NULL THEN
    UPDATE public.customers
    SET open_balance = open_balance + v_total, updated_at = now()
    WHERE id = v_cart.customer_id;
  END IF;

  -- Enqueue only — sale never blocks on channel send (Phase 13 worker).
  PERFORM public.enqueue_customer_receipts(v_inv);

  IF v_total >= v_large THEN
    PERFORM public.emit_domain_event(
      'large_order',
      'invoice:large:' || v_inv::text,
      jsonb_build_object('invoice_id', v_inv, 'total', v_total)
    );
  END IF;

  RETURN v_inv;
END;
$function$;

-- 5) Return gtrXXXXXX and stage/payment-method metadata in customer & guest order RPCs.
CREATE OR REPLACE FUNCTION public.get_customer_order(p_invoice_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_cust UUID := public._current_customer_id();
  v_order public.commerce_orders%ROWTYPE;
  v_inv public.sales_invoices%ROWTYPE;
  v_dn_status public.delivery_note_status;
  v_pick_status public.pick_list_status;
  v_active_job_id UUID;
  v_amount_paid NUMERIC := 0;
  v_doc_number TEXT;
BEGIN
  IF v_cust IS NULL THEN RAISE EXCEPTION 'customer profile required'; END IF;
  SELECT * INTO v_order FROM public.commerce_orders WHERE id = p_invoice_id AND customer_id = v_cust;
  IF FOUND THEN
    IF v_order.sales_invoice_id IS NOT NULL THEN
      v_inv := public._assert_customer_owns_invoice(v_order.sales_invoice_id);
      v_amount_paid := COALESCE(v_inv.amount_paid, 0);
      v_doc_number := COALESCE(v_order.document_number, v_inv.document_number);
      SELECT dn.status INTO v_dn_status FROM public.delivery_notes dn WHERE dn.sales_invoice_id = v_inv.id ORDER BY dn.created_at DESC LIMIT 1;
      SELECT pl.status INTO v_pick_status FROM public.pick_lists pl WHERE pl.sales_invoice_id = v_inv.id ORDER BY pl.created_at DESC LIMIT 1;
      SELECT dj.id INTO v_active_job_id FROM public.delivery_jobs dj JOIN public.delivery_notes dn ON dn.id = dj.delivery_note_id WHERE dn.sales_invoice_id = v_inv.id AND dj.status IN ('pending','dispatched') ORDER BY CASE dj.status WHEN 'dispatched' THEN 0 ELSE 1 END, dj.updated_at DESC, dj.created_at DESC LIMIT 1;
    ELSE
      SELECT COALESCE(v_order.document_number, c.document_number) INTO v_doc_number FROM public.pos_carts c WHERE c.id = v_order.cart_id;
      IF v_order.settled_payment_entry_id IS NOT NULL THEN v_amount_paid := v_order.total; END IF;
    END IF;
    RETURN jsonb_build_object(
      'invoice_id', COALESCE(v_order.sales_invoice_id, v_order.id),
      'commerce_order_id', v_order.id,
      'document_number', v_doc_number,
      'doc_type', 'invoice',
      'status', v_order.state,
      'fulfillment_mode', v_order.fulfillment_mode,
      'delivery_payment_method', v_inv.delivery_payment_method,
      'currency', v_order.currency,
      'exchange_rate_applied', v_order.exchange_rate_applied,
      'subtotal', v_order.subtotal,
      'total', v_order.total,
      'amount_paid', v_amount_paid,
      'amount_open', GREATEST(v_order.total - v_amount_paid, 0),
      'cart_id', v_order.cart_id,
      'posted_at', CASE WHEN v_order.sales_invoice_id IS NULL THEN NULL ELSE v_inv.posted_at END,
      'pick_list_status', v_pick_status,
      'delivery_note_status', v_dn_status,
      'active_delivery_job_id', v_active_job_id,
      'payment_exception', v_order.payment_exception
    );
  END IF;
  v_inv := public._assert_customer_owns_invoice(p_invoice_id);
  SELECT dn.status INTO v_dn_status FROM public.delivery_notes dn WHERE dn.sales_invoice_id = v_inv.id ORDER BY dn.created_at DESC LIMIT 1;
  SELECT pl.status INTO v_pick_status FROM public.pick_lists pl WHERE pl.sales_invoice_id = v_inv.id ORDER BY pl.created_at DESC LIMIT 1;
  SELECT dj.id INTO v_active_job_id FROM public.delivery_jobs dj JOIN public.delivery_notes dn ON dn.id = dj.delivery_note_id WHERE dn.sales_invoice_id = v_inv.id AND dj.status IN ('pending','dispatched') ORDER BY CASE dj.status WHEN 'dispatched' THEN 0 ELSE 1 END, dj.updated_at DESC, dj.created_at DESC LIMIT 1;
  RETURN jsonb_build_object(
    'invoice_id', v_inv.id,
    'document_number', v_inv.document_number,
    'doc_type', v_inv.doc_type,
    'status', v_inv.status,
    'fulfillment_mode', v_inv.fulfillment_mode,
    'delivery_payment_method', v_inv.delivery_payment_method,
    'currency', v_inv.currency,
    'exchange_rate_applied', v_inv.exchange_rate_applied,
    'subtotal', v_inv.subtotal,
    'total', v_inv.total,
    'amount_paid', v_inv.amount_paid,
    'amount_open', v_inv.total - v_inv.amount_paid,
    'cart_id', v_inv.cart_id,
    'posted_at', v_inv.posted_at,
    'pick_list_status', v_pick_status,
    'delivery_note_status', v_dn_status,
    'active_delivery_job_id', v_active_job_id
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.guest_checkout_status(p_request_id uuid, p_token text)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT jsonb_build_object(
    'order_id', o.id,
    'reference', COALESCE(si.document_number, o.document_number, c.document_number),
    'state', o.state,
    'total', o.total,
    'expires_at', o.reservation_expires_at,
    'pickup_location', CASE WHEN d.order_id IS NULL THEN w.name ELSE NULL END,
    'fulfillment_mode', o.fulfillment_mode,
    'delivery_payment_method', COALESCE(si.delivery_payment_method, c.delivery_payment_method),
    'paid', o.settled_payment_entry_id IS NOT NULL,
    'invoice_created', o.sales_invoice_id IS NOT NULL,
    'delivery_city', d.city,
    'delivery_fee', d.fee_usd,
    'min_days', d.min_days,
    'max_days', d.max_days,
    'delivery_status', j.status,
    'delivery_eta', j.eta_at,
    'pick_list_status', pl.status,
    'delivery_note_status', dn.status
  )
  FROM private.guest_checkout_requests g
  JOIN public.commerce_orders o ON o.id = g.order_id
  JOIN public.pos_carts c ON c.id = o.cart_id
  JOIN public.warehouses w ON w.id = o.warehouse_id
  LEFT JOIN public.sales_invoices si ON si.id = o.sales_invoice_id
  LEFT JOIN private.guest_delivery_details d ON d.order_id = o.id
  LEFT JOIN LATERAL (
    SELECT p.status FROM public.pick_lists p
    WHERE p.sales_invoice_id = o.sales_invoice_id
    ORDER BY p.created_at DESC LIMIT 1
  ) pl ON true
  LEFT JOIN LATERAL (
    SELECT n.status FROM public.delivery_notes n
    WHERE n.sales_invoice_id = o.sales_invoice_id
    ORDER BY n.created_at DESC LIMIT 1
  ) dn ON true
  LEFT JOIN LATERAL (
    SELECT dj.status, dj.eta_at
    FROM public.delivery_jobs dj
    JOIN public.delivery_notes n ON n.id = dj.delivery_note_id
    WHERE n.sales_invoice_id = o.sales_invoice_id
    ORDER BY CASE dj.status WHEN 'dispatched' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, dj.created_at DESC, dj.id
    LIMIT 1
  ) j ON true
  WHERE g.request_id = p_request_id
    AND length(p_token) = 64
    AND g.token_hash = sha256(convert_to(p_token, 'UTF8'));
$function$;

-- 6) Preserve guest delivery cart payment method (defaults to 'prepay' when null).
CREATE OR REPLACE FUNCTION private.attach_guest_delivery_payment_method()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NEW.fulfillment_mode = 'dispatch' AND EXISTS (
    SELECT 1
    FROM private.guest_delivery_details d
    JOIN public.commerce_orders o ON o.id = d.order_id
    WHERE o.cart_id = NEW.cart_id
  ) THEN
    NEW.delivery_payment_method := COALESCE(
      NEW.delivery_payment_method,
      (SELECT c.delivery_payment_method FROM public.pos_carts c WHERE c.id = NEW.cart_id),
      'prepay'::public.delivery_payment_method
    );
  END IF;
  RETURN NEW;
END $function$;

-- Keep the 9-arg public.checkout_guest_delivery signature unchanged and add an
-- explicit anon-only RPC for guest Pay-on-Delivery reservation requests.
CREATE OR REPLACE FUNCTION public.checkout_guest_delivery_on_delivery(
  p_request_id uuid,
  p_token text,
  p_lines jsonb,
  p_expected_total numeric,
  p_name text,
  p_phone text,
  p_zone_id uuid,
  p_line1 text,
  p_line2 text,
  p_delivery_payment_method public.delivery_payment_method
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_quote jsonb;
  v_line jsonb;
  v_cust uuid;
  v_cart uuid;
  v_order uuid;
  v_warehouse uuid;
  v_retail uuid;
  v_uom uuid;
  v_line_id uuid;
  v_existing jsonb;
  v_phone_hash bytea;
  v_zone private.storefront_delivery_zones%ROWTYPE;
  v_fee_item uuid;
BEGIN
  IF p_delivery_payment_method NOT IN ('cash_or_card_on_delivery', 'cash_on_delivery', 'card_on_delivery') THEN
    RAISE EXCEPTION 'Select cash, card, or cash or card on delivery';
  END IF;
  IF p_request_id IS NULL OR coalesce(p_token, '') !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Secure checkout reference required';
  END IF;
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Use the signed-in checkout';
  END IF;
  IF length(trim(coalesce(p_name, ''))) NOT BETWEEN 2 AND 100
     OR coalesce(p_phone, '') !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'Enter a name and international contact number';
  END IF;
  PERFORM pg_advisory_xact_lock(912602101);
  IF EXISTS (SELECT 1 FROM private.guest_checkout_requests WHERE request_id = p_request_id) THEN
    v_existing := public.guest_checkout_status(p_request_id, p_token);
    IF v_existing IS NULL THEN RAISE EXCEPTION 'Checkout reference unavailable'; END IF;
    RETURN v_existing;
  END IF;
  v_phone_hash := sha256(convert_to(p_phone, 'UTF8'));
  IF (SELECT count(*) FROM private.guest_checkout_requests WHERE phone_hash = v_phone_hash AND created_at > now() - interval '1 hour') >= 3
     OR EXISTS (SELECT 1 FROM private.guest_checkout_requests g JOIN public.commerce_orders o ON o.id = g.order_id WHERE g.phone_hash = v_phone_hash AND o.state IN ('awaiting_payment','payment_processing','payment_failed') AND o.reservation_expires_at > now())
     OR (SELECT count(*) FROM private.guest_checkout_requests g JOIN public.commerce_orders o ON o.id = g.order_id WHERE o.state IN ('awaiting_payment','payment_processing','payment_failed') AND o.reservation_expires_at > now()) >= 15
     OR (SELECT count(*) FROM private.guest_checkout_requests WHERE created_at > now() - interval '1 hour') >= 60 THEN
    RAISE EXCEPTION 'Guest reservation limit reached. Contact the store or try again later.';
  END IF;
  IF length(trim(coalesce(p_line1, ''))) NOT BETWEEN 5 AND 200
     OR length(coalesce(p_line2, '')) > 200
     OR coalesce(p_line1, '') ~ '[[:cntrl:]]'
     OR coalesce(p_line2, '') ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'Enter a valid delivery street address';
  END IF;
  SELECT * INTO v_zone FROM private.storefront_delivery_zones WHERE id = p_zone_id AND enabled FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Delivery is unavailable for this city'; END IF;
  v_quote := private.guest_delivery_quote(p_lines, p_zone_id);
  IF p_expected_total IS DISTINCT FROM (v_quote->>'total')::numeric THEN
    RAISE EXCEPTION 'Price changed. Review the refreshed cart before placing the order.';
  END IF;
  v_warehouse := (v_quote->>'warehouse_id')::uuid;
  SELECT id INTO STRICT v_retail FROM public.price_lists WHERE code = 'RETAIL' AND is_active AND currency = 'USD';
  INSERT INTO public.customers(display_name, phone_e164, price_list_id, currency, credit_limit, marketing_opt_in, sms_receipts, email_receipts, whatsapp_receipts)
    VALUES (trim(p_name), p_phone, v_retail, 'USD', 0, false, false, false, false)
    RETURNING id INTO v_cust;
  INSERT INTO public.pos_carts(document_number, customer_id, warehouse_id, currency, exchange_rate_applied, fulfillment_mode, channel, delivery_payment_method)
    VALUES (public.next_series_value('CART-'), v_cust, v_warehouse, 'USD', 1, 'dispatch', 'storefront', p_delivery_payment_method)
    RETURNING id INTO v_cart;
  FOR v_line IN SELECT value FROM jsonb_array_elements(v_quote->'lines') LOOP
    SELECT base_uom_id INTO STRICT v_uom FROM public.stock_items WHERE id = (v_line->>'id')::uuid;
    INSERT INTO public.pos_cart_lines(cart_id, stock_item_id, uom_id, qty, qty_base, unit_price, line_total, is_core_charge, issues_stock)
    VALUES (v_cart, (v_line->>'id')::uuid, v_uom, (v_line->>'qty')::numeric, (v_line->>'qty')::numeric, (v_line->>'unit_price')::numeric, round((v_line->>'unit_price')::numeric * (v_line->>'qty')::numeric, 2), false, true)
    RETURNING id INTO v_line_id;
    IF (v_line->>'core_charge')::numeric > 0 THEN
      INSERT INTO public.pos_cart_lines(cart_id, stock_item_id, parent_line_id, uom_id, qty, qty_base, unit_price, line_total, is_core_charge, issues_stock)
      VALUES (v_cart, (v_line->>'id')::uuid, v_line_id, v_uom, (v_line->>'qty')::numeric, (v_line->>'qty')::numeric, (v_line->>'core_charge')::numeric, round((v_line->>'core_charge')::numeric * (v_line->>'qty')::numeric, 2), true, false);
    END IF;
  END LOOP;
  INSERT INTO public.customer_addresses(customer_id, label, line1, line2, city, country, is_default)
    VALUES (v_cust, 'Guest delivery', trim(p_line1), nullif(trim(p_line2), ''), v_zone.city, 'Zimbabwe', true);
  IF v_zone.fee_usd > 0 THEN
    INSERT INTO public.stock_items(oem_part_number, description, base_uom_id)
      SELECT 'GTR-DELIVERY-SERVICE', 'Delivery service charge', id FROM public.uoms WHERE code = 'EA'
      ON CONFLICT (oem_part_number) DO NOTHING;
    SELECT id, base_uom_id INTO STRICT v_fee_item, v_uom
    FROM public.stock_items
    WHERE oem_part_number = 'GTR-DELIVERY-SERVICE'
      AND NOT EXISTS (SELECT 1 FROM public.stock_levels sl WHERE sl.stock_item_id = stock_items.id)
      AND NOT EXISTS (SELECT 1 FROM public.price_list_items pli WHERE pli.stock_item_id = stock_items.id);
    IF v_uom IS NULL THEN RAISE EXCEPTION 'Delivery service item unavailable'; END IF;
    INSERT INTO public.pos_cart_lines(cart_id, stock_item_id, uom_id, qty, qty_base, unit_price, line_total, is_core_charge, issues_stock)
    VALUES (v_cart, v_fee_item, v_uom, 1, 1, v_zone.fee_usd, v_zone.fee_usd, false, false);
  END IF;
  v_order := private.prepare_storefront_checkout_for_customer(v_cust, v_cart, p_request_id, interval '20 minutes');
  INSERT INTO private.guest_delivery_details(order_id, zone_id, city, line1, line2, fee_usd, min_days, max_days)
    VALUES (v_order, v_zone.id, v_zone.city, trim(p_line1), coalesce(trim(p_line2), ''), v_zone.fee_usd, v_zone.min_days, v_zone.max_days);
  INSERT INTO private.guest_checkout_requests(request_id, token_hash, phone_hash, order_id)
    VALUES (p_request_id, sha256(convert_to(p_token, 'UTF8')), v_phone_hash, v_order);
  RETURN public.guest_checkout_status(p_request_id, p_token);
END;
$function$;

REVOKE ALL ON FUNCTION public.checkout_guest_delivery_on_delivery(uuid, text, jsonb, numeric, text, text, uuid, text, text, public.delivery_payment_method) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.checkout_guest_delivery_on_delivery(uuid, text, jsonb, numeric, text, text, uuid, text, text, public.delivery_payment_method) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.checkout_guest_delivery_on_delivery(uuid, text, jsonb, numeric, text, text, uuid, text, text, public.delivery_payment_method) TO anon;

-- 7) Allow paired standalone Zimbabwe bank swipe machines alongside Android SmartPOS Intent terminals.
ALTER TABLE public.pos_card_terminals
  DROP CONSTRAINT IF EXISTS pos_card_terminals_adapter_key_check;

ALTER TABLE public.pos_card_terminals
  ADD CONSTRAINT pos_card_terminals_adapter_key_check
  CHECK (adapter_key IN ('android_intent_v1', 'zw_paired_terminal_v1'));

CREATE OR REPLACE FUNCTION public.upsert_pos_card_terminal(
  p_id uuid,
  p_code text,
  p_label text,
  p_acquirer_name text,
  p_external_terminal_id text,
  p_adapter_key text,
  p_adapter_config jsonb,
  p_warehouse_id uuid,
  p_device_id text,
  p_is_active boolean
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_id UUID;
  v_bad TEXT;
  v_config JSONB;
  v_allowed TEXT[] := ARRAY[
    'package_name','purchase_action','refund_action','status_action','reversal_action',
    'amount_minor_key','currency_key','reference_key','operation_key','original_transaction_id_key',
    'result_status_key','result_transaction_id_key','result_rrn_key','result_auth_code_key',
    'result_last4_key','result_scheme_key','result_response_code_key','result_response_message_key',
    'connection_mode','supported_schemes','terminal_model'
  ];
BEGIN
  IF NOT public.has_staff_role(ARRAY['admin']::public.staff_role[]) THEN
    RAISE EXCEPTION 'admin role required';
  END IF;
  IF trim(COALESCE(p_code, '')) = '' OR trim(COALESCE(p_label, '')) = '' THEN
    RAISE EXCEPTION 'terminal code and label required';
  END IF;
  IF COALESCE(p_adapter_key, '') NOT IN ('android_intent_v1', 'zw_paired_terminal_v1') THEN
    RAISE EXCEPTION 'unsupported terminal adapter';
  END IF;
  v_config := COALESCE(p_adapter_config, '{}'::jsonb);
  SELECT k INTO v_bad
  FROM jsonb_object_keys(v_config) AS x(k)
  WHERE NOT (k = ANY(v_allowed))
  LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'unsupported or sensitive terminal config key: %', v_bad;
  END IF;
  IF p_adapter_key = 'android_intent_v1' THEN
    IF trim(COALESCE(v_config->>'package_name', '')) = '' OR trim(COALESCE(v_config->>'purchase_action', '')) = '' THEN
      RAISE EXCEPTION 'android intent terminal requires package_name and purchase_action';
    END IF;
  ELSE
    IF trim(COALESCE(v_config->>'connection_mode', '')) = '' THEN
      v_config := v_config || jsonb_build_object('connection_mode', 'bluetooth_or_standalone');
    END IF;
  END IF;
  IF p_warehouse_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.warehouses WHERE id = p_warehouse_id AND is_active
  ) THEN
    RAISE EXCEPTION 'active warehouse required';
  END IF;
  INSERT INTO public.pos_card_terminals(
    id, code, label, acquirer_name, external_terminal_id,
    adapter_key, adapter_config, warehouse_id, device_id, is_active,
    created_by, updated_by
  )
  VALUES (
    COALESCE(p_id, gen_random_uuid()),
    trim(p_code),
    trim(p_label),
    NULLIF(trim(COALESCE(p_acquirer_name, '')), ''),
    NULLIF(trim(COALESCE(p_external_terminal_id, '')), ''),
    p_adapter_key,
    v_config,
    p_warehouse_id,
    NULLIF(trim(COALESCE(p_device_id, '')), ''),
    COALESCE(p_is_active, true),
    auth.uid(),
    auth.uid()
  )
  ON CONFLICT (code) DO UPDATE SET
    label = EXCLUDED.label,
    acquirer_name = EXCLUDED.acquirer_name,
    external_terminal_id = EXCLUDED.external_terminal_id,
    adapter_key = EXCLUDED.adapter_key,
    adapter_config = EXCLUDED.adapter_config,
    warehouse_id = EXCLUDED.warehouse_id,
    device_id = EXCLUDED.device_id,
    is_active = EXCLUDED.is_active,
    updated_by = auth.uid(),
    updated_at = now()
  RETURNING id INTO v_id;
  RETURN v_id;
END $function$;

COMMIT;
