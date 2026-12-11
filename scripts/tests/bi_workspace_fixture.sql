DO $$ BEGIN IF current_database()<>'gtr_bi_fixture_20261211' THEN RAISE EXCEPTION 'isolated fixture required'; END IF; END $$;
CREATE TABLE auth.users(id uuid PRIMARY KEY);
INSERT INTO auth.users VALUES ('00000000-0000-4000-8000-000000000001'),('00000000-0000-4000-8000-000000000002');
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT CASE WHEN current_setting('fixture.auth',true)='yes' THEN coalesce(nullif(current_setting('fixture.actor',true),''),'00000000-0000-4000-8000-000000000001')::uuid END $$;
CREATE TABLE public.staff_roles(user_id uuid,role text);
INSERT INTO public.staff_roles VALUES ('00000000-0000-4000-8000-000000000001','admin'),('00000000-0000-4000-8000-000000000002','admin');
CREATE FUNCTION public.my_module_access() RETURNS jsonb LANGUAGE sql AS $$ SELECT to_jsonb(string_to_array(current_setting('fixture.scopes',true),',')) $$;
CREATE FUNCTION public._assert_ai_analytics_staff() RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF auth.uid() IS NULL THEN RAISE EXCEPTION 'staff required'; END IF; END $$;
CREATE FUNCTION public.get_staff_overview_dashboard(timestamptz,timestamptz) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('permissions',jsonb_build_object('finance','finance'=ANY(string_to_array(current_setting('fixture.scopes',true),',')))) $$;
