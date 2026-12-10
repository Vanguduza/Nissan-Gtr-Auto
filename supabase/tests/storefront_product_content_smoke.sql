BEGIN;
DO $$ BEGIN
 IF has_table_privilege('anon','private.storefront_product_content','SELECT') OR has_table_privilege('authenticated','private.storefront_product_content','SELECT') THEN RAISE EXCEPTION 'raw editorial storage exposed'; END IF;
 IF has_function_privilege('anon','public.save_staff_storefront_product_content(uuid,text,jsonb,text,text,boolean)','EXECUTE') THEN RAISE EXCEPTION 'anonymous content mutation'; END IF;
END $$;
SET LOCAL ROLE anon;
DO $$ BEGIN
 IF public.get_storefront_product_content('ffffffff-0000-0000-0000-000000000123') IS NOT NULL THEN RAISE EXCEPTION 'unknown content leaked'; END IF;
END $$;
RESET ROLE;
ROLLBACK;
