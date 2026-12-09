BEGIN;

-- Issue an authorization assertion, not a signing key or a service credential.
-- The external sync issuer must sign only this result, never a client role.
CREATE FUNCTION public.management_sync_session_entitlement(p_role public.staff_role)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_session text := auth.jwt() ->> 'session_id';
  v_access_exp text := auth.jwt() ->> 'exp';
  v_now bigint := floor(extract(epoch FROM statement_timestamp()))::bigint;
  v_exp bigint;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated'
     OR v_uid IS NULL OR v_session IS NULL
     OR v_access_exp IS NULL OR v_access_exp !~ '^[0-9]{1,12}$'
     OR p_role IS NULL OR p_role::text NOT IN ('admin','sales','warehouse','finance','dispatcher')
     OR NOT public.is_staff()
     OR NOT public.has_staff_role(ARRAY[p_role]) THEN
    RETURN NULL;
  END IF;
  SELECT LEAST(v_now + 300, v_access_exp::bigint,
               COALESCE(floor(extract(epoch FROM s.not_after))::bigint, v_now + 300))
    INTO v_exp
  FROM auth.sessions s
  WHERE s.id::text = v_session AND s.user_id = v_uid;
  IF v_exp IS NULL OR v_exp <= v_now THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('subject', v_uid, 'role', p_role::text, 'expires_at', v_exp);
END;
$$;

REVOKE ALL ON FUNCTION public.management_sync_session_entitlement(public.staff_role)
FROM PUBLIC, anon, authenticated, authenticator, service_role;
GRANT EXECUTE ON FUNCTION public.management_sync_session_entitlement(public.staff_role) TO authenticated;

COMMIT;
