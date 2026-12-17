-- Match the customer projection and the admission boundary: a cancellation
-- can prevent a pending submission, but cannot recall an admitted one.
CREATE OR REPLACE FUNCTION public.revoke_waha_receipt(p_outbox_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor uuid := auth.uid();
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated'
    OR actor IS NULL
    OR coalesce(auth.jwt()->>'is_anonymous', 'false') = 'true'
  THEN
    RETURN false;
  END IF;

  UPDATE private.gtr_waha_receipt_routes
  SET revoked_at = coalesce(revoked_at, now()),
    state = CASE WHEN state IN ('queued', 'held') THEN 'revoked' ELSE state END
  WHERE outbox_id = p_outbox_id
    AND consented_by = actor
    AND state IN ('queued', 'claimed', 'held', 'revoked');

  RETURN FOUND;
END;
$$;
