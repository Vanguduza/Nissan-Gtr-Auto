BEGIN;
DO $$
DECLARE
  u uuid := gen_random_uuid();
  s uuid := gen_random_uuid();
  other_u uuid := gen_random_uuid();
  other_s uuid := gen_random_uuid();
  exp bigint := floor(extract(epoch FROM statement_timestamp()))::bigint + 600;
  claim jsonb;
  answer jsonb;
BEGIN
  IF NOT has_function_privilege('authenticated','public.management_sync_session_entitlement(public.staff_role)','EXECUTE')
     OR has_function_privilege('anon','public.management_sync_session_entitlement(public.staff_role)','EXECUTE')
     OR has_function_privilege('service_role','public.management_sync_session_entitlement(public.staff_role)','EXECUTE') THEN
    RAISE EXCEPTION 'incorrect issuer RPC privileges';
  END IF;
  INSERT INTO auth.users(id,aud,role,email,encrypted_password,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
  VALUES (u,'authenticated','authenticated',u::text||'@fixture.invalid','fixture','{}','{}',now(),now()),
         (other_u,'authenticated','authenticated',other_u::text||'@fixture.invalid','fixture','{}','{}',now(),now());
  UPDATE public.profiles SET is_staff=true,must_change_password=false WHERE id=u;
  INSERT INTO public.staff_roles(user_id,role) VALUES(u,'sales'),(u,'hr');
  INSERT INTO auth.sessions(id,user_id,created_at,updated_at,not_after)
    VALUES(s,u,now(),now(),now()+interval '120 seconds'),(other_s,other_u,now(),now(),NULL);
  claim := jsonb_build_object('sub',u,'role','authenticated','session_id',s,'exp',exp);
  PERFORM set_config('request.jwt.claim.sub',u::text,true);
  PERFORM set_config('request.jwt.claim.role','authenticated',true);
  PERFORM set_config('request.jwt.claims',claim::text,true);
  answer := public.management_sync_session_entitlement('sales');
  IF answer IS NULL OR answer->>'subject' IS DISTINCT FROM u::text OR answer->>'role' IS DISTINCT FROM 'sales'
     OR (answer->>'expires_at')::bigint > exp-480 THEN
    RAISE EXCEPTION 'legitimate staff session or expiry cap failed';
  END IF;
  IF public.management_sync_session_entitlement('admin') IS NOT NULL
     OR public.management_sync_session_entitlement('hr') IS NOT NULL
     OR public.management_sync_session_entitlement(NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'unassigned or out-of-scope role accepted';
  END IF;
  PERFORM set_config('request.jwt.claims',(claim||jsonb_build_object('session_id',other_s))::text,true);
  IF public.management_sync_session_entitlement('sales') IS NOT NULL THEN RAISE EXCEPTION 'foreign session accepted'; END IF;
  PERFORM set_config('request.jwt.claims',(claim-'session_id')::text,true);
  IF public.management_sync_session_entitlement('sales') IS NOT NULL THEN RAISE EXCEPTION 'missing session accepted'; END IF;
  PERFORM set_config('request.jwt.claims',(claim||jsonb_build_object('exp',exp-601))::text,true);
  IF public.management_sync_session_entitlement('sales') IS NOT NULL THEN RAISE EXCEPTION 'expired access accepted'; END IF;
  PERFORM set_config('request.jwt.claims',claim::text,true);
  UPDATE public.profiles SET must_change_password=true WHERE id=u;
  IF public.management_sync_session_entitlement('sales') IS NOT NULL THEN RAISE EXCEPTION 'password rotation bypass'; END IF;
  UPDATE public.profiles SET must_change_password=false WHERE id=u;
  UPDATE auth.sessions SET not_after=now()-interval '1 second' WHERE id=s;
  IF public.management_sync_session_entitlement('sales') IS NOT NULL THEN RAISE EXCEPTION 'expired session accepted'; END IF;
  UPDATE auth.sessions SET not_after=NULL WHERE id=s;
  DELETE FROM public.staff_roles WHERE user_id=u AND role='sales';
  IF public.management_sync_session_entitlement('sales') IS NOT NULL THEN RAISE EXCEPTION 'revoked role accepted'; END IF;
  INSERT INTO public.staff_roles(user_id,role) VALUES(u,'sales');
  DELETE FROM auth.sessions WHERE id=s;
  IF public.management_sync_session_entitlement('sales') IS NOT NULL THEN RAISE EXCEPTION 'deleted session accepted'; END IF;
  RAISE NOTICE 'management_sync_session_entitlement_smoke ok';
END $$;
ROLLBACK;
