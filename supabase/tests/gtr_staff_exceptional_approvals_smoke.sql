-- ACT-03: Governed dual-control exceptional approvals smoke test.
BEGIN;

DO $$
DECLARE
  v_customer uuid := gen_random_uuid();
  v_requester uuid := gen_random_uuid();
  v_approver uuid := gen_random_uuid();
  v_entity uuid := gen_random_uuid();
  v_created jsonb;
  v_decided jsonb;
  v_listed jsonb;
  v_approval_id uuid;
  v_denied boolean;
BEGIN
  IF has_table_privilege('anon', 'private.gtr_staff_exceptional_approvals', 'SELECT')
     OR has_table_privilege('authenticated', 'private.gtr_staff_exceptional_approvals', 'SELECT') THEN
    RAISE EXCEPTION 'private approval ledger must not expose direct table privileges';
  END IF;

  IF has_function_privilege('anon', 'public.request_gtr_exceptional_approval(text,text,uuid,text,jsonb)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.request_gtr_exceptional_approval(text,text,uuid,text,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.request_gtr_exceptional_approval(text,text,uuid,text,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'unexpected privileges on request_gtr_exceptional_approval';
  END IF;

  IF has_function_privilege('anon', 'public.decide_gtr_exceptional_approval(uuid,text,text)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.decide_gtr_exceptional_approval(uuid,text,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.decide_gtr_exceptional_approval(uuid,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'unexpected privileges on decide_gtr_exceptional_approval';
  END IF;

  INSERT INTO auth.users(
    instance_id, id, aud, role, email, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change
  )
  SELECT
    '00000000-0000-0000-0000-000000000000', x, 'authenticated', 'authenticated',
    x::text || '@approval-smoke.invalid', now(),
    '{"provider":"email","providers":["email"]}', '{}', now(), now(),
    '', '', '', ''
  FROM (VALUES (v_customer), (v_requester), (v_approver)) AS u(x);

  INSERT INTO public.profiles(id, full_name, is_staff)
  VALUES
    (v_customer, 'Approval Customer Fixture', false),
    (v_requester, 'Approval Finance Requester', true),
    (v_approver, 'Approval Admin Approver', true)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.staff_roles(user_id, role)
  VALUES (v_requester, 'finance'), (v_approver, 'admin')
  ON CONFLICT DO NOTHING;

  -- Non-staff customer is rejected.
  PERFORM set_config('request.jwt.claim.sub', v_customer::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', v_customer)::text, true);
  SET LOCAL ROLE authenticated;

  v_denied := false;
  BEGIN
    PERFORM public.request_gtr_exceptional_approval('price_override', 'sales_order', v_entity, 'Customer attempt');
  EXCEPTION WHEN SQLSTATE '42501' THEN
    v_denied := true;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'customer must not be allowed to create staff approval requests';
  END IF;

  RESET ROLE;

  -- Finance requester creates a pending approval request.
  PERFORM set_config('request.jwt.claim.sub', v_requester::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', v_requester)::text, true);
  SET LOCAL ROLE authenticated;

  v_created := public.request_gtr_exceptional_approval(
    'manual_adjustment',
    'sales_invoice',
    v_entity,
    'Approved variance adjustment under dual control',
    jsonb_build_object('delta_usd', 15.5)
  );
  v_approval_id := (v_created->>'id')::uuid;
  IF v_created->>'status' <> 'pending' THEN
    RAISE EXCEPTION 'expected pending status, got %', v_created->>'status';
  END IF;

  -- Requester cannot self-approve even when holding finance role (dual control).
  v_denied := false;
  BEGIN
    PERFORM public.decide_gtr_exceptional_approval(v_approval_id, 'approved', 'self approve attempt');
  EXCEPTION WHEN SQLSTATE '42501' THEN
    v_denied := true;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'dual control failed: requester must not self-approve';
  END IF;

  RESET ROLE;

  -- Independent admin approves the request.
  PERFORM set_config('request.jwt.claim.sub', v_approver::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', v_approver)::text, true);
  SET LOCAL ROLE authenticated;

  v_decided := public.decide_gtr_exceptional_approval(v_approval_id, 'approved', 'Verified with ledger evidence');
  IF v_decided->>'status' <> 'approved' OR (v_decided->>'decided_by')::uuid <> v_approver THEN
    RAISE EXCEPTION 'unexpected approval decision projection: %', v_decided;
  END IF;

  -- Repeat decision on already-decided item must fail.
  v_denied := false;
  BEGIN
    PERFORM public.decide_gtr_exceptional_approval(v_approval_id, 'rejected', 'double decide');
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_denied := true;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'already decided request must reject further transitions';
  END IF;

  v_listed := public.list_gtr_exceptional_approvals('approved', 20);
  IF NOT EXISTS (
    SELECT 1
    FROM jsonb_array_elements(v_listed) AS elem
    WHERE (elem->>'id')::uuid = v_approval_id AND elem->>'status' = 'approved'
  ) THEN
    RAISE EXCEPTION 'approved request missing from list_gtr_exceptional_approvals';
  END IF;

  RESET ROLE;
  RAISE NOTICE 'PASS: gtr_staff_exceptional_approvals dual-control smoke verified';
END $$;

ROLLBACK;
