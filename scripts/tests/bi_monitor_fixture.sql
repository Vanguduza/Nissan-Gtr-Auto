DO $$ BEGIN IF current_database()<>'gtr_bi_fixture_20261211' THEN RAISE EXCEPTION 'isolated fixture required';END IF;END $$;
CREATE TABLE public.profiles(id uuid PRIMARY KEY,is_staff boolean,must_change_password boolean);
INSERT INTO public.profiles VALUES ('00000000-0000-4000-8000-000000000001',true,false),('00000000-0000-4000-8000-000000000002',true,false);
