-- Preserve the reviewed baseline. A renewal must never reverse a revocation,
-- including when revocation races with the Edge pre-check.
CREATE OR REPLACE FUNCTION public.catalog_offline_record_device_grant(
  p_release_id uuid, p_user_id uuid, p_device_key_sha256 text, p_app_flavor text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF p_app_flavor NOT IN ('phone', 'tablet') THEN
    RAISE EXCEPTION 'invalid app flavor';
  END IF;
  INSERT INTO public.catalog_offline_device_grants AS existing
    (release_id,user_id,device_key_sha256,app_flavor)
  VALUES (p_release_id,p_user_id,p_device_key_sha256,p_app_flavor)
  ON CONFLICT (release_id,user_id,device_key_sha256,app_flavor)
  DO UPDATE SET last_granted_at = now()
  WHERE existing.revoked_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'device catalogue grant revoked';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.catalog_offline_record_device_grant(uuid,uuid,text,text)
  FROM PUBLIC, anon, authenticated, authenticator;
GRANT EXECUTE ON FUNCTION public.catalog_offline_record_device_grant(uuid,uuid,text,text)
  TO service_role;
