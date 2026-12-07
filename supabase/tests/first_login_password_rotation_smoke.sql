-- Disposable local database fixture. Never run against a live application.
BEGIN;
DO $$
DECLARE
  v_user uuid := gen_random_uuid();
  v_old_session uuid := gen_random_uuid();
  v_new_session uuid := gen_random_uuid();
  v_denied boolean := false;
BEGIN
  IF has_function_privilege('authenticated','private.staff_password_session_is_current(uuid)','EXECUTE')
     OR has_function_privilege('anon','private.staff_password_session_is_current(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'private session fence exposed to clients';
  END IF;
  INSERT INTO auth.users(id,aud,role,email,encrypted_password,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
  VALUES(v_user,'authenticated','authenticated',v_user::text||'@fixture.invalid',extensions.crypt('fixture-before-only',extensions.gen_salt('bf')),'{}','{}',now(),now());
  UPDATE public.profiles SET is_staff=true,must_change_password=true WHERE id=v_user;
  INSERT INTO public.staff_roles(user_id,role) VALUES(v_user,'sales');
  INSERT INTO auth.sessions(id,user_id,created_at,updated_at) VALUES(v_old_session,v_user,clock_timestamp()-interval '1 minute',clock_timestamp()-interval '1 minute');
  PERFORM set_config('request.jwt.claim.sub',v_user::text,true);
  PERFORM set_config('request.jwt.claim.role','authenticated',true);
  PERFORM set_config('request.jwt.claims',json_build_object('sub',v_user,'role','authenticated','session_id',v_old_session)::text,true);
  IF public.is_staff() OR public.has_staff_role(ARRAY['sales']::public.staff_role[]) THEN
    RAISE EXCEPTION 'pending password rotation must deny staff authorization';
  END IF;
  BEGIN
    PERFORM public.clear_must_change_password();
  EXCEPTION WHEN raise_exception THEN
    v_denied := true;
  END;
  IF NOT v_denied OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=v_user AND must_change_password) THEN
    RAISE EXCEPTION 'client RPC cleared password flag without password change';
  END IF;
  -- Simulate the Auth server persisting a changed password in this local fixture.
  UPDATE auth.users SET encrypted_password=extensions.crypt('fixture-after-only',extensions.gen_salt('bf')) WHERE id=v_user;
  IF EXISTS(SELECT 1 FROM public.profiles WHERE id=v_user AND must_change_password) THEN
    RAISE EXCEPTION 'Auth password change did not clear rotation requirement';
  END IF;
  PERFORM public.clear_must_change_password();
  IF public.is_staff() OR public.has_staff_role(ARRAY['sales']::public.staff_role[]) THEN
    RAISE EXCEPTION 'old session retained staff permissions after password rotation';
  END IF;
  INSERT INTO auth.sessions(id,user_id,created_at,updated_at) VALUES(v_new_session,v_user,clock_timestamp()+interval '1 second',clock_timestamp()+interval '1 second');
  PERFORM set_config('request.jwt.claims',json_build_object('sub',v_user,'role','authenticated','session_id',v_new_session)::text,true);
  IF NOT public.is_staff() OR NOT public.has_staff_role(ARRAY['sales']::public.staff_role[]) THEN
    RAISE EXCEPTION 'new session could not exercise permitted staff role';
  END IF;
  IF public.has_staff_role(ARRAY['admin']::public.staff_role[]) THEN
    RAISE EXCEPTION 'new session escalated to an unassigned role';
  END IF;
  RAISE NOTICE 'first_login_password_rotation_smoke ok';
END $$;
ROLLBACK;
