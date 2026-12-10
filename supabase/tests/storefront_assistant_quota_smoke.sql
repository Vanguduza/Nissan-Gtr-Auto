BEGIN;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_index WHERE indrelid='private.storefront_assistant_usage'::regclass AND indisprimary) THEN RAISE EXCEPTION 'quota usage has no replica identity'; END IF;
END $$;
DO $$
DECLARE i integer; uid uuid := 'ffffffff-0000-0000-0000-000000000123';
BEGIN
 IF has_function_privilege('anon','public.reserve_storefront_assistant_usage(uuid)','EXECUTE') OR has_function_privilege('authenticated','public.reserve_storefront_assistant_usage(uuid)','EXECUTE') THEN
  RAISE EXCEPTION 'customer can reserve quota directly';
 END IF;
END $$;
SET LOCAL ROLE service_role;
DO $$
DECLARE i integer; uid uuid := 'ffffffff-0000-0000-0000-000000000123';
BEGIN
 FOR i IN 1..10 LOOP
  IF NOT public.reserve_storefront_assistant_usage(uid) THEN RAISE EXCEPTION 'quota rejected early'; END IF;
 END LOOP;
 IF public.reserve_storefront_assistant_usage(uid) THEN RAISE EXCEPTION 'quota exceeded'; END IF;
END $$;
ROLLBACK;
