-- Disposable local Supabase only. All fixtures are rolled back.
BEGIN;
DO $$
DECLARE
  v_user uuid := gen_random_uuid();
  v_release uuid := gen_random_uuid();
  v_key text := repeat('a',64);
  v_revoked_at timestamptz := now() - interval '1 hour';
  v_first timestamptz;
  v_denied boolean := false;
BEGIN
  IF has_function_privilege('anon','public.catalog_offline_record_device_grant(uuid,uuid,text,text)','EXECUTE')
     OR has_function_privilege('authenticated','public.catalog_offline_record_device_grant(uuid,uuid,text,text)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.catalog_offline_record_device_grant(uuid,uuid,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'device-grant execution ACL incorrect';
  END IF;
  INSERT INTO auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
  VALUES(v_user,'authenticated','authenticated',v_user::text||'@fixture.invalid','{}','{}',now(),now());
  INSERT INTO public.catalog_offline_releases
    (id,maker_slug,version,schema_version,r2_object_key,encrypted_size_bytes,encrypted_sha256,key_secret_name,is_current)
  VALUES(v_release,'nissan','fixture-'||v_release::text,1,'fixture-only',1,repeat('b',64),'fixture-only',false);
  PERFORM public.catalog_offline_record_device_grant(v_release,v_user,v_key,'phone');
  SELECT first_granted_at INTO STRICT v_first FROM public.catalog_offline_device_grants
  WHERE release_id=v_release AND user_id=v_user AND device_key_sha256=v_key AND app_flavor='phone';
  UPDATE public.catalog_offline_device_grants SET last_granted_at=now()-interval '1 day'
  WHERE release_id=v_release AND user_id=v_user AND device_key_sha256=v_key AND app_flavor='phone';
  PERFORM public.catalog_offline_record_device_grant(v_release,v_user,v_key,'phone');
  IF NOT EXISTS(SELECT 1 FROM public.catalog_offline_device_grants WHERE release_id=v_release
      AND user_id=v_user AND device_key_sha256=v_key AND app_flavor='phone'
      AND first_granted_at=v_first AND last_granted_at=now() AND revoked_at IS NULL) THEN
    RAISE EXCEPTION 'active grant renewal lost original timestamp';
  END IF;
  -- Simulate revocation between the initial check and grant-recording RPC.
  IF public.catalog_offline_device_is_revoked(v_release,v_user,v_key,'phone') THEN
    RAISE EXCEPTION 'active grant incorrectly revoked';
  END IF;
  UPDATE public.catalog_offline_device_grants SET revoked_at=v_revoked_at
  WHERE release_id=v_release AND user_id=v_user AND device_key_sha256=v_key AND app_flavor='phone';
  BEGIN
    PERFORM public.catalog_offline_record_device_grant(v_release,v_user,v_key,'phone');
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := true;
  END;
  IF NOT v_denied OR NOT EXISTS(SELECT 1 FROM public.catalog_offline_device_grants
    WHERE release_id=v_release AND user_id=v_user AND device_key_sha256=v_key
    AND app_flavor='phone' AND revoked_at=v_revoked_at) THEN
    RAISE EXCEPTION 'revoked grant was renewed or modified';
  END IF;
  PERFORM public.catalog_offline_record_device_grant(v_release,v_user,v_key,'tablet');
  IF public.catalog_offline_device_is_revoked(v_release,v_user,v_key,'tablet') OR
     NOT public.catalog_offline_device_is_revoked(v_release,v_user,v_key,'phone') THEN
    RAISE EXCEPTION 'phone/tablet grant isolation lost';
  END IF;
  RAISE NOTICE 'catalogue_device_revocation_smoke ok';
END $$;
ROLLBACK;
