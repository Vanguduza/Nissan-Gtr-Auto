-- Allow storefront customers to edit or remove cart items cleanly when a cart
-- is still linked to an unpaid checkout reservation that has no unresolved or
-- settled provider payment, and provide an explicit owner-scoped cancellation
-- RPC so the Edge layer can verify Paynow status before releasing a hosted
-- session stuck in 'Created' (or refusing if 'Paid' / 'Sent').

CREATE OR REPLACE FUNCTION private.unlock_storefront_cart_if_unpaid(
  p_cart_id uuid,
  p_customer_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_cart public.pos_carts%ROWTYPE;
  v_order public.commerce_orders%ROWTYPE;
BEGIN
  IF p_cart_id IS NULL OR p_customer_id IS NULL THEN
    RETURN jsonb_build_object('unlocked', false, 'state', 'unauthorized');
  END IF;

  SELECT * INTO v_cart
  FROM public.pos_carts
  WHERE id = p_cart_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_cart.customer_id IS DISTINCT FROM p_customer_id
     OR v_cart.channel <> 'storefront'
     OR v_cart.status <> 'open' THEN
    RETURN jsonb_build_object('unlocked', false, 'state', 'unauthorized');
  END IF;

  IF v_cart.checkout_order_id IS NULL AND v_cart.checkout_locked_at IS NULL THEN
    RETURN jsonb_build_object('unlocked', true, 'state', 'already_open');
  END IF;

  IF v_cart.checkout_order_id IS NULL AND v_cart.checkout_locked_at IS NOT NULL THEN
    UPDATE public.pos_carts
    SET checkout_locked_at = NULL,
        updated_at = now()
    WHERE id = v_cart.id;
    RETURN jsonb_build_object('unlocked', true, 'state', 'cleared_orphan_lock');
  END IF;

  SELECT * INTO v_order
  FROM public.commerce_orders
  WHERE id = v_cart.checkout_order_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_order.state IN ('payment_expired', 'cancelled', 'refunded', 'returned') THEN
    UPDATE public.pos_carts
    SET checkout_locked_at = NULL,
        checkout_order_id = NULL,
        updated_at = now()
    WHERE id = v_cart.id;
    RETURN jsonb_build_object(
      'unlocked', true,
      'state', 'cleared_terminal_order',
      'order_id', v_cart.checkout_order_id
    );
  END IF;

  IF v_order.settled_payment_entry_id IS NOT NULL OR v_order.finalized_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'unlocked', false,
      'state', 'paid',
      'order_id', v_order.id
    );
  END IF;

  IF private.commerce_order_is_terminal_unpaid(v_order.id) THEN
    PERFORM private.release_commerce_order(
      v_order.id,
      'cancelled'::public.commerce_order_state,
      'cancelled by customer to edit cart'
    );
    UPDATE public.pos_carts
    SET checkout_locked_at = NULL,
        checkout_order_id = NULL,
        updated_at = now()
    WHERE id = v_cart.id
      AND checkout_order_id = v_order.id;
    RETURN jsonb_build_object(
      'unlocked', true,
      'state', 'cancelled',
      'order_id', v_order.id
    );
  END IF;

  RETURN jsonb_build_object(
    'unlocked', false,
    'state', 'provider_check_required',
    'order_id', v_order.id,
    'active_payment_provider', v_order.active_payment_provider
  );
END;
$$;
REVOKE ALL ON FUNCTION private.unlock_storefront_cart_if_unpaid(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.cancel_customer_commerce_order(
  p_order_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_cust uuid := public._current_customer_id();
  v_order public.commerce_orders%ROWTYPE;
BEGIN
  IF v_cust IS NULL THEN
    RAISE EXCEPTION 'customer profile required';
  END IF;
  IF p_order_id IS NULL THEN
    RAISE EXCEPTION 'order_id required';
  END IF;

  SELECT * INTO v_order
  FROM public.commerce_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND OR v_order.customer_id IS DISTINCT FROM v_cust THEN
    RAISE EXCEPTION 'commerce order not found';
  END IF;

  IF v_order.settled_payment_entry_id IS NOT NULL OR v_order.finalized_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', false,
      'state', 'paid',
      'order_id', v_order.id
    );
  END IF;

  IF v_order.state IN ('payment_expired', 'cancelled', 'refunded', 'returned') THEN
    UPDATE public.pos_carts
    SET checkout_locked_at = NULL,
        checkout_order_id = NULL,
        updated_at = now()
    WHERE id = v_order.cart_id
      AND status = 'open'
      AND checkout_order_id = v_order.id;
    RETURN jsonb_build_object(
      'ok', true,
      'state', v_order.state::text,
      'order_id', v_order.id,
      'cart_id', v_order.cart_id
    );
  END IF;

  IF private.commerce_order_is_terminal_unpaid(v_order.id) THEN
    PERFORM private.release_commerce_order(
      v_order.id,
      'cancelled'::public.commerce_order_state,
      'cancelled by customer to edit cart'
    );
    UPDATE public.pos_carts
    SET checkout_locked_at = NULL,
        checkout_order_id = NULL,
        updated_at = now()
    WHERE id = v_order.cart_id
      AND status = 'open'
      AND checkout_order_id = v_order.id;
    RETURN jsonb_build_object(
      'ok', true,
      'state', 'cancelled',
      'order_id', v_order.id,
      'cart_id', v_order.cart_id
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', false,
    'state', 'provider_check_required',
    'order_id', v_order.id,
    'cart_id', v_order.cart_id,
    'active_payment_provider', v_order.active_payment_provider
  );
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_customer_commerce_order(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_customer_commerce_order(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.add_customer_cart_line(
  p_cart_id uuid,
  p_stock_item_id uuid,
  p_uom_id uuid,
  p_qty numeric
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_id UUID;
  v_cust UUID;
BEGIN
  PERFORM public._storefront_rpc_enter();
  BEGIN
    v_cust := public._current_customer_id();
    IF v_cust IS NOT NULL THEN
      PERFORM private.unlock_storefront_cart_if_unpaid(p_cart_id, v_cust);
    END IF;
    PERFORM public._assert_customer_owns_open_cart(p_cart_id);
    v_id := public.add_cart_line(p_cart_id, p_stock_item_id, p_uom_id, p_qty);
  EXCEPTION
    WHEN OTHERS THEN
      PERFORM public._storefront_rpc_exit();
      RAISE;
  END;
  PERFORM public._storefront_rpc_exit();
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_customer_cart_line_qty(
  p_line_id uuid,
  p_qty numeric
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_cart_id uuid;
  v_result uuid;
  v_cust uuid;
BEGIN
  SELECT cart_id INTO v_cart_id
  FROM public.pos_cart_lines
  WHERE id = p_line_id;
  IF v_cart_id IS NULL THEN
    RAISE EXCEPTION 'cart line not found';
  END IF;

  PERFORM public._storefront_rpc_enter();
  BEGIN
    v_cust := public._current_customer_id();
    IF v_cust IS NOT NULL THEN
      PERFORM private.unlock_storefront_cart_if_unpaid(v_cart_id, v_cust);
    END IF;
    PERFORM public._assert_customer_owns_open_cart(v_cart_id);
    v_result := public.set_pos_cart_line_qty(p_line_id, p_qty);
  EXCEPTION
    WHEN OTHERS THEN
      PERFORM public._storefront_rpc_exit();
      RAISE;
  END;
  PERFORM public._storefront_rpc_exit();
  RETURN v_result;
END;
$$;

NOTIFY pgrst, 'reload schema';
