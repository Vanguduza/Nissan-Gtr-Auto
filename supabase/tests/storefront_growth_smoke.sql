BEGIN;
DO $$
BEGIN
 IF has_table_privilege('anon','private.storefront_campaigns','SELECT') OR has_table_privilege('authenticated','private.storefront_campaigns','SELECT') THEN RAISE EXCEPTION 'campaign storage exposed'; END IF;
 IF has_function_privilege('anon','public.save_staff_storefront_campaign(uuid,text,text,uuid,text,timestamptz,timestamptz,integer,boolean)','EXECUTE') THEN RAISE EXCEPTION 'anonymous campaign writer'; END IF;
 IF has_table_privilege('anon','public.customer_service_reminders','SELECT') OR has_table_privilege('anon','public.customer_price_watches','SELECT') THEN RAISE EXCEPTION 'anonymous private alerts'; END IF;
 IF has_column_privilege('authenticated','public.customer_price_watches','customer_id','INSERT') OR has_column_privilege('authenticated','public.customer_service_reminders','customer_id','UPDATE') THEN RAISE EXCEPTION 'customer identity writable'; END IF;
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.customer_service_reminders'::regclass) OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.customer_price_watches'::regclass) THEN RAISE EXCEPTION 'missing ownership RLS'; END IF;
END $$;
SET LOCAL ROLE anon;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.list_storefront_purchase_suggestions('buy_again')) THEN RAISE EXCEPTION 'anonymous purchase history leaked'; END IF;
 IF EXISTS(SELECT 1 FROM public.list_storefront_purchase_suggestions('invalid')) THEN RAISE EXCEPTION 'invalid recommendation mode'; END IF;
END $$;
RESET ROLE;
ROLLBACK;
