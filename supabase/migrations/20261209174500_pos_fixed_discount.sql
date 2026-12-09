-- Exact fixed-value discount in cart currency, preserving existing approval and audit.
BEGIN;
CREATE FUNCTION public.apply_pos_cart_fixed_discount_governed(p_cart_id uuid, p_discount_amount numeric, p_reason_code text, p_notes text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE
  c public.pos_carts%ROWTYPE; r RECORD;
  v_total numeric; v_percent numeric; v_before jsonb; v_after jsonb; v_audit uuid;
  v_cumulative numeric := 0; v_allocated numeric := 0; v_next numeric; v_target numeric; v_unit numeric; v_actual numeric;
BEGIN
  PERFORM public._require_sales_staff();
  PERFORM private.require_pos_reason('discount_percent', p_reason_code);
  IF p_discount_amount IS NULL OR p_discount_amount::text IN ('NaN','Infinity','-Infinity') OR p_discount_amount <= 0 OR p_discount_amount <> round(p_discount_amount,2) THEN
    RAISE EXCEPTION 'positive fixed discount with at most two decimal places required';
  END IF;
  SELECT * INTO c FROM public.pos_carts WHERE id=p_cart_id FOR UPDATE;
  IF NOT FOUND OR c.status <> 'open' OR c.checkout_order_id IS NOT NULL THEN RAISE EXCEPTION 'editable open cart required'; END IF;
  PERFORM public._require_cart_mutate(p_cart_id);
  PERFORM 1 FROM public.pos_cart_lines WHERE cart_id=p_cart_id FOR UPDATE;
  SELECT coalesce(sum(line_total) FILTER (WHERE NOT is_core_charge),0),
         coalesce(jsonb_agg(jsonb_build_object('id',id,'unit_price',unit_price,'line_total',line_total,'is_core_charge',is_core_charge) ORDER BY id),'[]'::jsonb)
    INTO v_total,v_before FROM public.pos_cart_lines WHERE cart_id=p_cart_id;
  IF v_total <= 0 OR p_discount_amount > v_total THEN RAISE EXCEPTION 'discount exceeds discountable subtotal'; END IF;
  v_percent := p_discount_amount * 100 / v_total;
  IF public.pos_action_requires_manager('discount_percent',v_percent) AND NOT public.is_pos_approver() THEN RAISE EXCEPTION 'POS manager approval required'; END IF;
  FOR r IN SELECT id,qty,line_total FROM public.pos_cart_lines WHERE cart_id=p_cart_id AND NOT is_core_charge ORDER BY id LOOP
    v_cumulative := v_cumulative + r.line_total;
    v_next := round(p_discount_amount * v_cumulative / v_total,2);
    v_target := r.line_total - (v_next-v_allocated);
    v_allocated := v_next;
    v_unit := round(v_target / r.qty,4);
    IF v_unit < 0 OR round(v_unit*r.qty,2) <> v_target THEN
      RAISE EXCEPTION 'fixed amount cannot be represented exactly at current quantity and unit-price precision';
    END IF;
    UPDATE public.pos_cart_lines SET unit_price=v_unit,line_total=v_target WHERE id=r.id;
  END LOOP;
  SELECT coalesce(sum(line_total) FILTER (WHERE NOT is_core_charge),0),
         coalesce(jsonb_agg(jsonb_build_object('id',id,'unit_price',unit_price,'line_total',line_total,'is_core_charge',is_core_charge) ORDER BY id),'[]'::jsonb)
    INTO v_actual,v_after FROM public.pos_cart_lines WHERE cart_id=p_cart_id;
  IF v_total-v_actual <> p_discount_amount THEN RAISE EXCEPTION 'discount reconciliation failed'; END IF;
  UPDATE public.pos_carts SET updated_at=now() WHERE id=p_cart_id;
  v_audit:=public._log_pos_action('discount_applied','pos_carts',p_cart_id,v_before,
    jsonb_build_object('lines',v_after,'discount_percent',v_percent,'discount_amount',p_discount_amount,'discount_mode','fixed','currency',c.currency),
    concat_ws(' · ',p_reason_code,p_notes));
  UPDATE public.pos_action_audit SET reason_code=p_reason_code,approved_by_user_id=CASE WHEN public.is_pos_approver() THEN auth.uid() ELSE NULL END,approval_policy_action='discount_percent' WHERE id=v_audit;
  RETURN p_cart_id;
END $$;
REVOKE ALL ON FUNCTION public.apply_pos_cart_fixed_discount_governed(uuid,numeric,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.apply_pos_cart_fixed_discount_governed(uuid,numeric,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.pos_badge_approve(p_badge text, p_action text, p_args jsonb DEFAULT '{}'::jsonb, p_device_id text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE
  b public.staff_approval_badges%ROWTYPE;
  v_parts text[]; v_secret text; v_grant uuid; v_result jsonb; v_name text; v_holder_user uuid;
  v_err text; v_reject text; a jsonb := COALESCE(p_args, '{}'::jsonb);
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'sign in required'; END IF;
  IF p_action NOT IN ('discount','price_override','void_sale','refund','cash_out','till_variance','till_handover','repair_paid_order',
                      'split_refund_approve','split_refund_complete','split_refund_fail',
                      'return_post','core_return','warranty_approve','warranty_reject','card_refund_begin','card_refund_finish') THEN
    RAISE EXCEPTION 'unknown action %', p_action;
  END IF;
  IF (SELECT count(*) FROM public.staff_badge_approvals x
      WHERE x.requested_by = auth.uid() AND x.outcome = 'rejected' AND x.created_at > now() - interval '15 minutes') >= 5 THEN
    RAISE EXCEPTION 'too many rejected badge scans; try again in 15 minutes or ask the approver to sign in';
  END IF;

  v_parts := string_to_array(trim(COALESCE(p_badge, '')), ':');
  IF array_length(v_parts, 1) = 3 AND v_parts[1] = 'GTRMGR1' AND v_parts[2] ~ '^[0-9a-f-]{36}$' THEN
    v_secret := v_parts[3];
    SELECT * INTO b FROM public.staff_approval_badges WHERE id = v_parts[2]::uuid FOR UPDATE;
  END IF;
  v_reject := CASE
    WHEN b.id IS NULL THEN 'not an approval badge'
    WHEN b.token_sha256 <> encode(extensions.digest(v_secret, 'sha256'), 'hex') THEN 'badge not recognised'
    WHEN b.revoked_at IS NOT NULL THEN 'badge revoked'
    WHEN b.expires_at <= now() THEN 'badge expired'
    WHEN private.badge_holder_source(b.employee_id, b.user_id) IS NULL THEN 'badge holder is no longer an approver'
    ELSE NULL END;
  IF v_reject IS NOT NULL THEN
    INSERT INTO public.staff_badge_approvals(badge_id, approver_employee_id, approver_user_id, requested_by, action, args, device_id, outcome, error)
    VALUES (b.id, b.employee_id, b.user_id, auth.uid(), p_action, a, p_device_id, 'rejected', v_reject);
    RETURN jsonb_build_object('ok', false, 'error', v_reject);
  END IF;
  v_holder_user := COALESCE(b.user_id, (SELECT e.user_id FROM public.employees e WHERE e.id = b.employee_id));
  SELECT COALESCE(e.full_name, u.email::text) INTO v_name
  FROM (SELECT 1) one LEFT JOIN public.employees e ON e.id = b.employee_id LEFT JOIN auth.users u ON u.id = b.user_id;

  BEGIN
    INSERT INTO private.staff_badge_grants(txid, requested_by, approver_employee_id, approver_user_id, badge_id)
    VALUES (txid_current(), auth.uid(), b.employee_id, v_holder_user, b.id) RETURNING id INTO v_grant;
    PERFORM set_config('gtr.pos_badge_grant', v_grant::text, true);

    v_result := CASE p_action
      WHEN 'discount' THEN CASE WHEN a ? 'amount' THEN to_jsonb(public.apply_pos_cart_fixed_discount_governed((a->>'cart_id')::uuid, (a->>'amount')::numeric, a->>'reason_code', a->>'notes')) ELSE to_jsonb(public.apply_pos_cart_discount_governed((a->>'cart_id')::uuid, (a->>'percent')::numeric, a->>'reason_code', a->>'notes')) END
      WHEN 'price_override' THEN to_jsonb(public.apply_pos_line_price_override_governed((a->>'line_id')::uuid, (a->>'unit_price')::numeric, a->>'reason_code', a->>'notes'))
      WHEN 'void_sale' THEN to_jsonb(public.void_pos_cart_governed((a->>'cart_id')::uuid, a->>'reason_code', a->>'notes'))
      WHEN 'refund' THEN to_jsonb(public.post_pos_refund_governed((a->>'invoice_id')::uuid, a->>'reason_code', a->>'notes'))
      WHEN 'cash_out' THEN to_jsonb(public.record_pos_till_cash_movement((a->>'session_id')::uuid, (a->>'kind')::public.pos_till_cash_movement_kind,
                                     (a->>'amount')::numeric, a->>'reason_code', a->>'notes'))
      WHEN 'till_variance' THEN to_jsonb(public.approve_pos_till_variance((a->>'session_id')::uuid, a->>'reason_code', a->>'notes'))
      WHEN 'till_handover' THEN to_jsonb(public.handover_pos_till_session((a->>'session_id')::uuid, (a->>'new_operator_user_id')::uuid, a->>'notes'))
      WHEN 'repair_paid_order' THEN to_jsonb(public.repair_pos_paid_order((a->>'order_id')::uuid, a->>'notes'))
      WHEN 'split_refund_approve' THEN public.approve_pos_split_refund((a->>'refund_id')::uuid, COALESCE(a->>'fee_policy', 'business_absorbs'),
                                     (a->>'estimated_provider_fee')::numeric, (a->>'estimated_transfer_fee')::numeric,
                                     COALESCE((a->>'customer_fee')::numeric, 0), COALESCE((a->>'expected_days')::integer, 3), a->>'notes')
      WHEN 'split_refund_complete' THEN public.complete_pos_split_refund((a->>'refund_id')::uuid, a->>'provider_ref',
                                     (a->>'actual_provider_fee')::numeric, (a->>'actual_transfer_fee')::numeric,
                                     (a->>'actual_customer_fee')::numeric, a->>'notes')
      WHEN 'split_refund_fail' THEN public.fail_pos_split_refund((a->>'refund_id')::uuid, a->>'reason')
      WHEN 'return_post' THEN to_jsonb(public.post_pos_return_case((a->>'return_case_id')::uuid))
      WHEN 'core_return' THEN to_jsonb(public.post_pos_core_return((a->>'invoice_id')::uuid, (a->>'core_line_id')::uuid, (a->>'qty')::numeric,
                                     (a->>'resolution')::public.pos_core_return_resolution, a->>'reason_code', (a->>'till_session_id')::uuid, a->>'notes'))
      WHEN 'warranty_approve' THEN to_jsonb(public.approve_pos_warranty_claim((a->>'claim_id')::uuid, (a->>'resolution')::public.warranty_claim_resolution,
                                     a->'lines', a->'replacement_lines'))
      WHEN 'warranty_reject' THEN to_jsonb(public.reject_pos_warranty_claim((a->>'claim_id')::uuid, a->>'reason'))
      WHEN 'card_refund_begin' THEN public.begin_pos_card_terminal_refund((a->>'invoice_id')::uuid, (a->>'terminal_id')::uuid, (a->>'request_id')::uuid)
      WHEN 'card_refund_finish' THEN public.finalize_pos_card_terminal_refund((a->>'attempt_id')::uuid, a->>'notes')
    END;

    -- The governed functions stamp auth.uid() as approver; under a badge the approver is its holder.
    UPDATE public.pos_action_audit SET approved_by_user_id = v_holder_user, approved_by_employee_id = b.employee_id
    WHERE created_at = now() AND actor_user_id = auth.uid() AND approved_by_user_id = auth.uid();
    DELETE FROM private.staff_badge_grants WHERE id = v_grant;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  PERFORM set_config('gtr.pos_badge_grant', '', true);

  IF v_err IS NOT NULL THEN
    INSERT INTO public.staff_badge_approvals(badge_id, approver_employee_id, approver_user_id, requested_by, action, args, device_id, outcome, error)
    VALUES (b.id, b.employee_id, b.user_id, auth.uid(), p_action, a, p_device_id, 'failed', v_err);
    RETURN jsonb_build_object('ok', false, 'error', v_err, 'manager_name', v_name);
  END IF;
  UPDATE public.staff_approval_badges SET last_used_at = now(), use_count = use_count + 1 WHERE id = b.id;
  INSERT INTO public.staff_badge_approvals(badge_id, approver_employee_id, approver_user_id, requested_by, action, args, device_id, outcome, result)
  VALUES (b.id, b.employee_id, b.user_id, auth.uid(), p_action, a, p_device_id, 'approved', jsonb_build_object('value', v_result));
  RETURN jsonb_build_object('ok', true, 'manager_name', v_name, 'result', v_result);
END $_$;
COMMIT;
