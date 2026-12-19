-- POS dual-currency till drawers (USD + ZiG), handover auto clock-in for
-- not-yet-logged-in/clocked-in staff, duplicate cart line merging, and
-- warehouse-scoped POS popular spares availability.

-- 1. Allow a device and operator to hold one open USD drawer AND one open ZiG drawer.
ALTER TABLE public.pos_till_sessions
  ADD COLUMN IF NOT EXISTS drawer_group_id uuid;

CREATE INDEX IF NOT EXISTS pos_till_sessions_drawer_group_idx
  ON public.pos_till_sessions (drawer_group_id)
  WHERE drawer_group_id IS NOT NULL;

DROP INDEX IF EXISTS public.pos_till_one_open_device_uidx;
CREATE UNIQUE INDEX pos_till_one_open_device_uidx
  ON public.pos_till_sessions (device_id, currency)
  WHERE status = ANY (ARRAY['open'::public.pos_till_session_status, 'variance_pending'::public.pos_till_session_status]);

DROP INDEX IF EXISTS public.pos_till_one_open_operator_uidx;
CREATE UNIQUE INDEX pos_till_one_open_operator_uidx
  ON public.pos_till_sessions (operator_user_id, currency)
  WHERE status = ANY (ARRAY['open'::public.pos_till_session_status, 'variance_pending'::public.pos_till_session_status]);

CREATE OR REPLACE FUNCTION public.open_pos_till_session(
  p_warehouse_id uuid,
  p_device_id text,
  p_opening_float numeric,
  p_currency public.currency_code DEFAULT 'USD'::public.currency_code
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_id uuid;
  v_device text := trim(COALESCE(p_device_id, ''));
  v_group uuid;
  v_existing public.pos_till_sessions%ROWTYPE;
BEGIN
  PERFORM public._require_sales_staff();
  IF v_device = '' THEN
    RAISE EXCEPTION 'device_id required';
  END IF;
  IF COALESCE(p_opening_float, -1) < 0 THEN
    RAISE EXCEPTION 'opening_float must be >= 0';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.warehouses
    WHERE id = p_warehouse_id AND is_active AND NOT COALESCE(is_quarantine, false)
  ) THEN
    RAISE EXCEPTION 'active saleable warehouse required';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.pos_till_sessions
    WHERE (device_id = v_device OR operator_user_id = auth.uid())
      AND currency = p_currency
      AND status IN ('open'::public.pos_till_session_status, 'variance_pending'::public.pos_till_session_status)
  ) THEN
    RAISE EXCEPTION 'device or operator already has an open % till session', p_currency;
  END IF;

  SELECT * INTO v_existing
  FROM public.pos_till_sessions
  WHERE (device_id = v_device OR operator_user_id = auth.uid())
    AND status IN ('open'::public.pos_till_session_status, 'variance_pending'::public.pos_till_session_status)
  ORDER BY opened_at DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.warehouse_id <> p_warehouse_id THEN
      RAISE EXCEPTION 'second currency till must use the same warehouse as the active till';
    END IF;
    v_group := COALESCE(v_existing.drawer_group_id, gen_random_uuid());
    IF v_existing.drawer_group_id IS NULL THEN
      UPDATE public.pos_till_sessions
      SET drawer_group_id = v_group, updated_at = now()
      WHERE id = v_existing.id;
    END IF;
  END IF;

  INSERT INTO public.pos_till_sessions(
    device_id, warehouse_id, currency, operator_user_id, opened_by, opening_float, drawer_group_id
  ) VALUES (
    v_device, p_warehouse_id, p_currency, auth.uid(), auth.uid(), round(p_opening_float, 2), v_group
  ) RETURNING id INTO v_id;

  INSERT INTO public.pos_till_session_events(session_id, event_type, actor_user_id, detail)
  VALUES (
    v_id,
    'opened',
    auth.uid(),
    jsonb_build_object(
      'opening_float', round(p_opening_float, 2),
      'currency', p_currency,
      'warehouse_id', p_warehouse_id,
      'drawer_group_id', v_group
    )
  );
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.open_pos_dual_till_session(
  p_warehouse_id uuid,
  p_device_id text,
  p_usd_opening_float numeric DEFAULT 0,
  p_zig_opening_float numeric DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_device text := trim(COALESCE(p_device_id, ''));
  v_group uuid := gen_random_uuid();
  v_usd public.pos_till_sessions%ROWTYPE;
  v_zig public.pos_till_sessions%ROWTYPE;
BEGIN
  PERFORM public._require_sales_staff();
  IF v_device = '' THEN
    RAISE EXCEPTION 'device_id required';
  END IF;
  IF COALESCE(p_usd_opening_float, -1) < 0 OR COALESCE(p_zig_opening_float, -1) < 0 THEN
    RAISE EXCEPTION 'opening floats must be >= 0';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.warehouses
    WHERE id = p_warehouse_id AND is_active AND NOT COALESCE(is_quarantine, false)
  ) THEN
    RAISE EXCEPTION 'active saleable warehouse required';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.pos_till_sessions
    WHERE (device_id = v_device OR operator_user_id = auth.uid())
      AND status IN ('open'::public.pos_till_session_status, 'variance_pending'::public.pos_till_session_status)
  ) THEN
    RAISE EXCEPTION 'device or operator already has an open till session';
  END IF;

  INSERT INTO public.pos_till_sessions(
    device_id, warehouse_id, currency, operator_user_id, opened_by, opening_float, drawer_group_id
  ) VALUES (
    v_device, p_warehouse_id, 'USD'::public.currency_code, auth.uid(), auth.uid(), round(p_usd_opening_float, 2), v_group
  ) RETURNING * INTO v_usd;

  INSERT INTO public.pos_till_sessions(
    device_id, warehouse_id, currency, operator_user_id, opened_by, opening_float, drawer_group_id
  ) VALUES (
    v_device, p_warehouse_id, 'ZIG'::public.currency_code, auth.uid(), auth.uid(), round(p_zig_opening_float, 2), v_group
  ) RETURNING * INTO v_zig;

  INSERT INTO public.pos_till_session_events(session_id, event_type, actor_user_id, detail)
  VALUES
    (
      v_usd.id,
      'opened',
      auth.uid(),
      jsonb_build_object(
        'opening_float', round(p_usd_opening_float, 2),
        'currency', 'USD',
        'warehouse_id', p_warehouse_id,
        'drawer_group_id', v_group,
        'dual_currency', true
      )
    ),
    (
      v_zig.id,
      'opened',
      auth.uid(),
      jsonb_build_object(
        'opening_float', round(p_zig_opening_float, 2),
        'currency', 'ZIG',
        'warehouse_id', p_warehouse_id,
        'drawer_group_id', v_group,
        'dual_currency', true
      )
    );

  RETURN jsonb_build_array(to_jsonb(v_usd), to_jsonb(v_zig));
END;
$function$;

REVOKE ALL ON FUNCTION public.open_pos_dual_till_session(uuid, text, numeric, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.open_pos_dual_till_session(uuid, text, numeric, numeric) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.list_my_open_pos_till_sessions(
  p_device_id text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT COALESCE(
    jsonb_agg(
      to_jsonb(s)
      ORDER BY (s.currency = 'USD'::public.currency_code) DESC, s.currency ASC, s.opened_at DESC
    ),
    '[]'::jsonb
  )
  FROM public.pos_till_sessions s
  WHERE s.status IN ('open'::public.pos_till_session_status, 'variance_pending'::public.pos_till_session_status)
    AND (
      s.operator_user_id = auth.uid()
      OR (
        p_device_id IS NOT NULL
        AND trim(p_device_id) <> ''
        AND s.device_id = trim(p_device_id)
      )
    );
$function$;

REVOKE ALL ON FUNCTION public.list_my_open_pos_till_sessions(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_my_open_pos_till_sessions(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_my_open_pos_till_session(
  p_device_id text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  s public.pos_till_sessions%ROWTYPE;
BEGIN
  SELECT * INTO s
  FROM public.pos_till_sessions
  WHERE status IN ('open'::public.pos_till_session_status, 'variance_pending'::public.pos_till_session_status)
    AND (
      operator_user_id = auth.uid()
      OR (
        p_device_id IS NOT NULL
        AND trim(p_device_id) <> ''
        AND device_id = trim(p_device_id)
      )
    )
  ORDER BY (currency = 'USD'::public.currency_code) DESC, opened_at DESC
  LIMIT 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN to_jsonb(s);
END;
$function$;

CREATE OR REPLACE FUNCTION public.attach_pos_cart_till_session(
  p_cart_id uuid,
  p_session_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  s public.pos_till_sessions%ROWTYPE;
  s2 public.pos_till_sessions%ROWTYPE;
  c public.pos_carts%ROWTYPE;
  v_target_session_id uuid;
BEGIN
  PERFORM public._require_sales_staff();

  SELECT * INTO s
  FROM public.pos_till_sessions
  WHERE id = p_session_id
  FOR UPDATE;
  IF NOT FOUND OR s.status <> 'open'::public.pos_till_session_status OR s.operator_user_id <> auth.uid() THEN
    RAISE EXCEPTION 'active operator till session required';
  END IF;

  SELECT * INTO c
  FROM public.pos_carts
  WHERE id = p_cart_id
    AND status = 'open'
    AND warehouse_id = s.warehouse_id
    AND created_by = auth.uid()
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'open cart at till warehouse required';
  END IF;

  v_target_session_id := s.id;
  IF c.currency <> s.currency AND s.drawer_group_id IS NOT NULL THEN
    SELECT * INTO s2
    FROM public.pos_till_sessions
    WHERE drawer_group_id = s.drawer_group_id
      AND operator_user_id = auth.uid()
      AND warehouse_id = c.warehouse_id
      AND currency = c.currency
      AND status = 'open'::public.pos_till_session_status
    LIMIT 1
    FOR UPDATE;
    IF FOUND THEN
      v_target_session_id := s2.id;
    END IF;
  END IF;

  UPDATE public.pos_carts
  SET till_session_id = v_target_session_id, updated_at = now()
  WHERE id = c.id;
  RETURN c.id;
END;
$function$;

-- 2. Handover operators include not-yet-logged-in/clocked-in staff; handover auto clocks them in.
DROP FUNCTION IF EXISTS public.list_pos_handover_operators();
CREATE FUNCTION public.list_pos_handover_operators()
RETURNS TABLE(
  user_id uuid,
  employee_code text,
  full_name text,
  roles text[],
  is_clocked_in boolean,
  has_logged_in boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT
    e.user_id,
    e.employee_code::text,
    e.full_name,
    ARRAY(
      SELECT sr.role::text
      FROM public.staff_roles sr
      WHERE sr.user_id = e.user_id
      ORDER BY sr.role::text
    ),
    COALESCE((
      SELECT ae.event_type = 'clock_in'::public.attendance_event_type
      FROM public.attendance_events ae
      WHERE ae.employee_id = e.id
      ORDER BY ae.occurred_at DESC, ae.created_at DESC
      LIMIT 1
    ), false) AS is_clocked_in,
    EXISTS (
      SELECT 1
      FROM auth.users u
      WHERE u.id = e.user_id
        AND u.last_sign_in_at IS NOT NULL
    ) AS has_logged_in
  FROM public.employees e
  WHERE (
    auth.role() = 'service_role'
    OR public.has_staff_role(ARRAY['admin', 'sales']::public.staff_role[])
    OR public.is_pos_approver()
  )
    AND e.status = 'active'
    AND e.user_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.staff_roles sr
      WHERE sr.user_id = e.user_id
        AND sr.role IN ('sales'::public.staff_role, 'admin'::public.staff_role)
    )
  ORDER BY e.full_name, e.employee_code;
$function$;

REVOKE ALL ON FUNCTION public.list_pos_handover_operators() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_pos_handover_operators() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.handover_pos_till_session(
  p_session_id uuid,
  p_new_operator_user_id uuid,
  p_notes text DEFAULT NULL::text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  s public.pos_till_sessions%ROWTYPE;
  v_emp record;
  v_session_ids uuid[];
  v_currencies public.currency_code[];
  v_sid uuid;
  v_last_event public.attendance_event_type;
  v_clock_in_id uuid;
  v_auto_clocked_in boolean := false;
  v_note text;
BEGIN
  IF NOT public.is_pos_approver() THEN
    RAISE EXCEPTION 'POS manager approval required';
  END IF;

  SELECT * INTO s
  FROM public.pos_till_sessions
  WHERE id = p_session_id
  FOR UPDATE;
  IF NOT FOUND OR s.status <> 'open'::public.pos_till_session_status THEN
    RAISE EXCEPTION 'open till session required';
  END IF;
  IF p_new_operator_user_id IS NULL OR p_new_operator_user_id = s.operator_user_id THEN
    RAISE EXCEPTION 'different operator required';
  END IF;

  SELECT e.id, e.employee_code, e.full_name
  INTO v_emp
  FROM public.employees e
  WHERE e.user_id = p_new_operator_user_id
    AND e.status = 'active'
    AND EXISTS (
      SELECT 1
      FROM public.staff_roles sr
      WHERE sr.user_id = e.user_id
        AND sr.role IN ('sales'::public.staff_role, 'admin'::public.staff_role)
    )
  LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'active sales/admin operator required';
  END IF;

  IF s.drawer_group_id IS NOT NULL THEN
    SELECT array_agg(t.id ORDER BY (t.currency = 'USD'::public.currency_code) DESC, t.currency ASC),
           array_agg(t.currency ORDER BY (t.currency = 'USD'::public.currency_code) DESC, t.currency ASC)
    INTO v_session_ids, v_currencies
    FROM (
      SELECT id, currency
      FROM public.pos_till_sessions
      WHERE drawer_group_id = s.drawer_group_id
        AND operator_user_id = s.operator_user_id
        AND status = 'open'::public.pos_till_session_status
      ORDER BY id
      FOR UPDATE
    ) t;
  ELSE
    v_session_ids := ARRAY[s.id];
    v_currencies := ARRAY[s.currency];
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.pos_till_sessions
    WHERE operator_user_id = p_new_operator_user_id
      AND status IN ('open'::public.pos_till_session_status, 'variance_pending'::public.pos_till_session_status)
      AND NOT (id = ANY(v_session_ids))
      AND (currency = ANY(v_currencies) OR warehouse_id <> s.warehouse_id)
  ) THEN
    RAISE EXCEPTION 'new operator already has an open till';
  END IF;

  UPDATE public.pos_till_sessions
  SET operator_user_id = p_new_operator_user_id, updated_at = now()
  WHERE id = ANY(v_session_ids);

  SELECT ae.event_type
  INTO v_last_event
  FROM public.attendance_events ae
  WHERE ae.employee_id = v_emp.id
  ORDER BY ae.occurred_at DESC, ae.created_at DESC
  LIMIT 1;

  IF v_last_event IS DISTINCT FROM 'clock_in'::public.attendance_event_type THEN
    v_note := concat_ws(' · ', 'Auto clock-in on till handover', NULLIF(trim(COALESCE(p_notes, '')), ''));
    INSERT INTO public.attendance_events(
      employee_id, event_type, occurred_at, source, notes, recorded_by
    ) VALUES (
      v_emp.id, 'clock_in'::public.attendance_event_type, now(), 'manual', v_note, auth.uid()
    ) RETURNING id INTO v_clock_in_id;
    v_auto_clocked_in := true;
  END IF;

  FOREACH v_sid IN ARRAY v_session_ids LOOP
    INSERT INTO public.pos_till_session_events(session_id, event_type, actor_user_id, detail)
    VALUES (
      v_sid,
      'handover',
      auth.uid(),
      jsonb_build_object(
        'from_operator_user_id', s.operator_user_id,
        'to_operator_user_id', p_new_operator_user_id,
        'employee_id', v_emp.id,
        'auto_clocked_in', v_auto_clocked_in,
        'clock_in_event_id', v_clock_in_id,
        'drawer_group_id', s.drawer_group_id,
        'session_ids', to_jsonb(v_session_ids),
        'notes', p_notes
      )
    );
  END LOOP;

  RETURN p_session_id;
END;
$function$;

-- 3. Merge duplicate items in carts by incrementing qty on the existing line (incl. core & kit children).
CREATE OR REPLACE FUNCTION public.add_cart_line(
  p_cart_id uuid,
  p_stock_item_id uuid,
  p_uom_id uuid,
  p_qty numeric
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_cart public.pos_carts%ROWTYPE;
  v_price numeric;
  v_core numeric;
  v_currency public.currency_code;
  v_qty_base numeric;
  v_part_id uuid;
  v_core_id uuid;
  v_kit public.item_kits%ROWTYPE;
  v_existing public.pos_cart_lines%ROWTYPE;
  v_child public.pos_cart_lines%ROWTYPE;
  v_new_qty numeric;
  v_new_qty_base numeric;
  v_component_per_kit numeric;
  v_comp record;
  v_comp_qty numeric;
  v_comp_base numeric;
  v_comp_id uuid;
BEGIN
  PERFORM public._require_cart_mutate(p_cart_id);

  SELECT * INTO v_cart
  FROM public.pos_carts
  WHERE id = p_cart_id
  FOR UPDATE;

  IF NOT FOUND OR v_cart.status <> 'open' THEN
    RAISE EXCEPTION 'open cart not found';
  END IF;
  IF p_qty IS NULL OR p_qty <= 0 THEN
    RAISE EXCEPTION 'qty must be > 0';
  END IF;

  SELECT * INTO v_kit
  FROM public.item_kits
  WHERE stock_item_id = p_stock_item_id
    AND is_active;

  SELECT r.unit_price, r.core_charge, r.currency
  INTO v_price, v_core, v_currency
  FROM public.resolve_item_price(v_cart.customer_id, p_stock_item_id) r;

  IF v_currency IS NULL OR v_currency IS DISTINCT FROM v_cart.currency THEN
    RAISE EXCEPTION 'price currency % does not match cart currency %; cross-currency cart pricing is not allowed',
      COALESCE(v_currency::text, 'NULL'), v_cart.currency;
  END IF;

  v_qty_base := public.convert_to_base_uom(p_stock_item_id, p_uom_id, p_qty);

  SELECT * INTO v_existing
  FROM public.pos_cart_lines
  WHERE cart_id = p_cart_id
    AND stock_item_id = p_stock_item_id
    AND uom_id = p_uom_id
    AND parent_line_id IS NULL
    AND is_core_charge = false
    AND COALESCE(qty_fulfilled, 0) = 0
    AND unit_price = v_price
    AND kit_id IS NOT DISTINCT FROM v_kit.id
    AND kit_line_kind IS NOT DISTINCT FROM (
      CASE WHEN v_kit.id IS NOT NULL THEN 'header'::public.kit_line_kind ELSE NULL END
    )
  ORDER BY created_at ASC, id ASC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    v_new_qty := v_existing.qty + p_qty;
    v_new_qty_base := public.convert_to_base_uom(p_stock_item_id, p_uom_id, v_new_qty);

    UPDATE public.pos_cart_lines
    SET qty = v_new_qty,
        qty_base = v_new_qty_base,
        line_total = round(v_existing.unit_price * v_new_qty, 2)
    WHERE id = v_existing.id;

    FOR v_child IN
      SELECT *
      FROM public.pos_cart_lines
      WHERE parent_line_id = v_existing.id
      ORDER BY created_at
      FOR UPDATE
    LOOP
      IF v_child.is_core_charge THEN
        UPDATE public.pos_cart_lines
        SET qty = v_new_qty,
            qty_base = v_new_qty_base,
            line_total = round(v_child.unit_price * v_new_qty, 2)
        WHERE id = v_child.id;
      ELSIF v_child.kit_line_kind = 'component' THEN
        SELECT kc.qty
        INTO v_component_per_kit
        FROM public.item_kit_components kc
        WHERE kc.kit_id = v_existing.kit_id
          AND kc.component_item_id = v_child.stock_item_id
          AND kc.uom_id = v_child.uom_id
        ORDER BY kc.created_at
        LIMIT 1;
        IF v_component_per_kit IS NULL OR v_component_per_kit <= 0 THEN
          RAISE EXCEPTION 'kit BOM mismatch for dependent component %', v_child.id;
        END IF;
        v_comp_qty := v_component_per_kit * v_new_qty;
        v_comp_base := public.convert_to_base_uom(v_child.stock_item_id, v_child.uom_id, v_comp_qty);
        UPDATE public.pos_cart_lines
        SET qty = v_comp_qty,
            qty_base = v_comp_base,
            line_total = round(v_child.unit_price * v_comp_qty, 2)
        WHERE id = v_child.id;
      END IF;
    END LOOP;

    UPDATE public.pos_carts SET updated_at = now() WHERE id = p_cart_id;
    RETURN v_existing.id;
  END IF;

  IF v_kit.id IS NOT NULL AND v_kit.sell_mode = 'explode' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.item_kit_components WHERE kit_id = v_kit.id
    ) THEN
      RAISE EXCEPTION 'explode kit % has no BOM components', v_kit.id;
    END IF;

    INSERT INTO public.pos_cart_lines(
      cart_id, stock_item_id, uom_id, qty, qty_base, unit_price, line_total,
      is_core_charge, issues_stock, kit_id, kit_line_kind
    ) VALUES (
      p_cart_id, p_stock_item_id, p_uom_id, p_qty, v_qty_base, v_price,
      round(v_price * p_qty, 2), false, false, v_kit.id, 'header'
    ) RETURNING id INTO v_part_id;

    IF v_core IS NOT NULL AND v_core > 0 THEN
      INSERT INTO public.pos_cart_lines(
        cart_id, stock_item_id, parent_line_id, uom_id, qty, qty_base,
        unit_price, line_total, is_core_charge, issues_stock, kit_id, kit_line_kind
      ) VALUES (
        p_cart_id, p_stock_item_id, v_part_id, p_uom_id, p_qty, v_qty_base,
        v_core, round(v_core * p_qty, 2), true, false, v_kit.id, NULL
      ) RETURNING id INTO v_core_id;
    END IF;

    FOR v_comp IN
      SELECT * FROM public.item_kit_components WHERE kit_id = v_kit.id ORDER BY created_at
    LOOP
      v_comp_qty := v_comp.qty * p_qty;
      v_comp_base := public.convert_to_base_uom(v_comp.component_item_id, v_comp.uom_id, v_comp_qty);
      INSERT INTO public.pos_cart_lines(
        cart_id, stock_item_id, parent_line_id, uom_id, qty, qty_base,
        unit_price, line_total, is_core_charge, issues_stock, kit_id, kit_line_kind
      ) VALUES (
        p_cart_id, v_comp.component_item_id, v_part_id, v_comp.uom_id,
        v_comp_qty, v_comp_base, 0, 0, false, true, v_kit.id, 'component'
      ) RETURNING id INTO v_comp_id;
    END LOOP;

    UPDATE public.pos_carts SET updated_at = now() WHERE id = p_cart_id;
    RETURN v_part_id;
  END IF;

  INSERT INTO public.pos_cart_lines(
    cart_id, stock_item_id, uom_id, qty, qty_base, unit_price, line_total,
    is_core_charge, issues_stock, kit_id, kit_line_kind
  ) VALUES (
    p_cart_id, p_stock_item_id, p_uom_id, p_qty, v_qty_base, v_price,
    round(v_price * p_qty, 2), false, true, v_kit.id,
    CASE WHEN v_kit.id IS NOT NULL THEN 'header'::public.kit_line_kind ELSE NULL END
  ) RETURNING id INTO v_part_id;

  IF v_core IS NOT NULL AND v_core > 0 THEN
    INSERT INTO public.pos_cart_lines(
      cart_id, stock_item_id, parent_line_id, uom_id, qty, qty_base,
      unit_price, line_total, is_core_charge, issues_stock, kit_id, kit_line_kind
    ) VALUES (
      p_cart_id, p_stock_item_id, v_part_id, p_uom_id, p_qty, v_qty_base,
      v_core, round(v_core * p_qty, 2), true, false, v_kit.id, NULL
    ) RETURNING id INTO v_core_id;
  END IF;

  UPDATE public.pos_carts SET updated_at = now() WHERE id = p_cart_id;
  RETURN v_part_id;
END;
$function$;

-- 4. Warehouse-scoped POS popular spares availability (preserving 2-arg list_pos_popular_spares signature).
CREATE OR REPLACE FUNCTION public.list_pos_popular_spares_at_warehouse(
  p_days integer DEFAULT 90,
  p_limit integer DEFAULT 8,
  p_warehouse_id uuid DEFAULT NULL::uuid
)
RETURNS TABLE(
  stock_item_id uuid,
  oem_part_number text,
  description text,
  units_sold numeric,
  saleable_qty numeric,
  unit_price numeric,
  currency public.currency_code,
  image_storage_path text
)
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public._require_sales_staff();
  RETURN QUERY
  WITH sold AS (
    SELECT sil.stock_item_id, SUM(sil.qty) AS units_sold
    FROM public.sales_invoice_lines sil
    JOIN public.sales_invoices inv ON inv.id = sil.invoice_id
    WHERE inv.doc_type = 'invoice'
      AND inv.status = 'posted'
      AND COALESCE(inv.posted_at, inv.created_at) >= now() - make_interval(days => GREATEST(1, LEAST(p_days, 365)))
      AND NOT sil.is_core_charge
    GROUP BY sil.stock_item_id
  )
  SELECT
    si.id,
    si.oem_part_number::text,
    si.description,
    sold.units_sold,
    CASE
      WHEN p_warehouse_id IS NOT NULL THEN public.get_inventory_available_quantity(si.id, p_warehouse_id)::numeric
      ELSE COALESCE(stock.saleable_qty, 0)::numeric
    END,
    price.unit_price,
    price.currency,
    image.storage_path
  FROM sold
  JOIN public.stock_items si ON si.id = sold.stock_item_id
  LEFT JOIN LATERAL (
    SELECT SUM(sl.quantity)::numeric AS saleable_qty
    FROM public.stock_levels sl
    JOIN public.warehouses w ON w.id = sl.warehouse_id
    WHERE sl.stock_item_id = si.id AND w.is_active AND NOT w.is_quarantine
  ) stock ON true
  LEFT JOIN LATERAL (
    SELECT pli.unit_price, pl.currency
    FROM public.price_lists pl
    JOIN public.price_list_items pli ON pli.price_list_id = pl.id
    WHERE pl.is_default AND pl.is_active AND pli.stock_item_id = si.id
    ORDER BY pl.created_at DESC
    LIMIT 1
  ) price ON true
  LEFT JOIN LATERAL (
    SELECT sii.storage_path
    FROM public.stock_item_images sii
    WHERE sii.stock_item_id = si.id
    ORDER BY sii.is_primary DESC, sii.sort_order, sii.created_at
    LIMIT 1
  ) image ON true
  ORDER BY sold.units_sold DESC, si.oem_part_number
  LIMIT GREATEST(1, LEAST(p_limit, 24));
END;
$function$;

REVOKE ALL ON FUNCTION public.list_pos_popular_spares_at_warehouse(integer, integer, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_pos_popular_spares_at_warehouse(integer, integer, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.list_pos_popular_spares(
  p_days integer DEFAULT 90,
  p_limit integer DEFAULT 8
)
RETURNS TABLE(
  stock_item_id uuid,
  oem_part_number text,
  description text,
  units_sold numeric,
  saleable_qty numeric,
  unit_price numeric,
  currency public.currency_code,
  image_storage_path text
)
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $function$
  SELECT * FROM public.list_pos_popular_spares_at_warehouse(p_days, p_limit, NULL::uuid);
$function$;

REVOKE ALL ON FUNCTION public.list_pos_popular_spares(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_pos_popular_spares(integer, integer) TO authenticated, service_role;
