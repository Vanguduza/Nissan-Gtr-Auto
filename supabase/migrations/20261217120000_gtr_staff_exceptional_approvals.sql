-- ACT-03: Governed dual-control staff exceptional approvals ledger.
-- Requesters (authorised staff roles) may submit exceptional operational/financial
-- approval requests; only an independent admin/finance approver (decided_by <> requested_by)
-- may approve or reject them. AI assistants and external channels have zero access.

CREATE TABLE IF NOT EXISTS private.gtr_staff_exceptional_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action_kind text NOT NULL CHECK (
    action_kind IN (
      'manual_adjustment',
      'price_override',
      'credit_memo_release',
      'purchase_order_exception',
      'stock_writeoff'
    )
  ),
  entity_type text NOT NULL CHECK (length(trim(entity_type)) BETWEEN 1 AND 80),
  entity_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 500),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by uuid NOT NULL REFERENCES auth.users(id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES auth.users(id),
  decision_note text,
  decided_at timestamptz,
  CONSTRAINT gtr_staff_exceptional_approvals_dual_control CHECK (
    (decided_by IS NULL AND decided_at IS NULL AND status = 'pending')
    OR (
      decided_by IS NOT NULL
      AND decided_at IS NOT NULL
      AND decided_by <> requested_by
      AND status IN ('approved', 'rejected')
    )
  )
);

CREATE INDEX IF NOT EXISTS gtr_staff_exceptional_approvals_status_idx
  ON private.gtr_staff_exceptional_approvals (status, requested_at DESC);

CREATE INDEX IF NOT EXISTS gtr_staff_exceptional_approvals_entity_idx
  ON private.gtr_staff_exceptional_approvals (entity_type, entity_id, status);

ALTER TABLE private.gtr_staff_exceptional_approvals ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE private.gtr_staff_exceptional_approvals
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.request_gtr_exceptional_approval(
  p_action_kind text,
  p_entity_type text,
  p_entity_id uuid,
  p_reason text,
  p_payload jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_action text := lower(trim(coalesce(p_action_kind, '')));
  v_entity_type text := lower(trim(coalesce(p_entity_type, '')));
  v_reason text := trim(coalesce(p_reason, ''));
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_row private.gtr_staff_exceptional_approvals%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT public.has_staff_role(
    ARRAY['admin','finance','warehouse','sales','dispatcher','hr']::public.staff_role[]
  ) THEN
    RAISE EXCEPTION 'Unauthorized staff approval request' USING ERRCODE = '42501';
  END IF;

  IF p_entity_id IS NULL THEN
    RAISE EXCEPTION 'Entity ID is required' USING ERRCODE = '22023';
  END IF;

  IF v_action NOT IN (
    'manual_adjustment',
    'price_override',
    'credit_memo_release',
    'purchase_order_exception',
    'stock_writeoff'
  ) THEN
    RAISE EXCEPTION 'Unsupported exceptional action kind: %', v_action USING ERRCODE = '22023';
  END IF;

  IF length(v_entity_type) < 1 OR length(v_entity_type) > 80 THEN
    RAISE EXCEPTION 'Invalid entity type' USING ERRCODE = '22023';
  END IF;

  IF length(v_reason) < 3 OR length(v_reason) > 500 THEN
    RAISE EXCEPTION 'Approval reason must be between 3 and 500 characters' USING ERRCODE = '22023';
  END IF;

  IF jsonb_typeof(v_payload) <> 'object' THEN
    RAISE EXCEPTION 'Payload must be a JSON object' USING ERRCODE = '22023';
  END IF;

  INSERT INTO private.gtr_staff_exceptional_approvals (
    action_kind,
    entity_type,
    entity_id,
    reason,
    payload,
    status,
    requested_by
  )
  VALUES (
    v_action,
    v_entity_type,
    p_entity_id,
    v_reason,
    v_payload,
    'pending',
    v_uid
  )
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'action_kind', v_row.action_kind,
    'entity_type', v_row.entity_type,
    'entity_id', v_row.entity_id,
    'status', v_row.status,
    'requested_by', v_row.requested_by,
    'requested_at', v_row.requested_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.decide_gtr_exceptional_approval(
  p_approval_id uuid,
  p_decision text,
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_decision text := lower(trim(coalesce(p_decision, '')));
  v_note text := NULLIF(left(trim(coalesce(p_note, '')), 500), '');
  v_row private.gtr_staff_exceptional_approvals%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT public.has_staff_role(
    ARRAY['admin','finance']::public.staff_role[]
  ) THEN
    RAISE EXCEPTION 'Unauthorized exceptional approval decision' USING ERRCODE = '42501';
  END IF;

  IF p_approval_id IS NULL OR v_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid approval decision request' USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_row
  FROM private.gtr_staff_exceptional_approvals
  WHERE id = p_approval_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Approval request not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_row.status <> 'pending' THEN
    RAISE EXCEPTION 'Approval request is already %', v_row.status USING ERRCODE = '22023';
  END IF;

  IF v_row.requested_by = v_uid THEN
    RAISE EXCEPTION 'Dual control requires a different approver than the requester' USING ERRCODE = '42501';
  END IF;

  UPDATE private.gtr_staff_exceptional_approvals
  SET
    status = v_decision,
    decided_by = v_uid,
    decision_note = v_note,
    decided_at = now()
  WHERE id = v_row.id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'action_kind', v_row.action_kind,
    'entity_type', v_row.entity_type,
    'entity_id', v_row.entity_id,
    'status', v_row.status,
    'requested_by', v_row.requested_by,
    'decided_by', v_row.decided_by,
    'decision_note', v_row.decision_note,
    'decided_at', v_row.decided_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.list_gtr_exceptional_approvals(
  p_status text DEFAULT NULL,
  p_limit integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_status text := NULLIF(lower(trim(coalesce(p_status, ''))), '');
  v_limit integer := LEAST(GREATEST(coalesce(p_limit, 50), 1), 100);
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL OR NOT public.has_staff_role(
    ARRAY['admin','finance','warehouse','sales','dispatcher','hr']::public.staff_role[]
  ) THEN
    RAISE EXCEPTION 'Unauthorized exceptional approval read' USING ERRCODE = '42501';
  END IF;

  IF v_status IS NOT NULL AND v_status NOT IN ('pending', 'approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid approval status filter' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', a.id,
        'action_kind', a.action_kind,
        'entity_type', a.entity_type,
        'entity_id', a.entity_id,
        'reason', a.reason,
        'payload', a.payload,
        'status', a.status,
        'requested_by', a.requested_by,
        'requested_at', a.requested_at,
        'decided_by', a.decided_by,
        'decision_note', a.decision_note,
        'decided_at', a.decided_at
      )
      ORDER BY a.requested_at DESC, a.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_rows
  FROM (
    SELECT *
    FROM private.gtr_staff_exceptional_approvals
    WHERE v_status IS NULL OR status = v_status
    ORDER BY requested_at DESC, id DESC
    LIMIT v_limit
  ) a;

  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.request_gtr_exceptional_approval(text, text, uuid, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.decide_gtr_exceptional_approval(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.list_gtr_exceptional_approvals(text, integer)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.request_gtr_exceptional_approval(text, text, uuid, text, jsonb)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.decide_gtr_exceptional_approval(uuid, text, text)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_gtr_exceptional_approvals(text, integer)
  TO authenticated;

NOTIFY pgrst, 'reload schema';
