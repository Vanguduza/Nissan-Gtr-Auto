BEGIN;
DO $$
BEGIN
 IF has_function_privilege('anon','public.storefront_embedding_snapshot(uuid,integer)','EXECUTE')
 OR has_function_privilege('authenticated','public.storefront_embedding_snapshot(uuid,integer)','EXECUTE')
 OR NOT has_function_privilege('service_role','public.storefront_embedding_snapshot(uuid,integer)','EXECUTE')
 THEN RAISE EXCEPTION 'unexpected index snapshot privileges'; END IF;
END $$;
SET LOCAL ROLE service_role;
DO $$
DECLARE snapshot jsonb; expected_ids jsonb; expected_sources jsonb;
BEGIN
 SELECT public.storefront_embedding_snapshot(NULL,3) INTO snapshot;
 SELECT coalesce(jsonb_agg(p.stock_item_id ORDER BY p.stock_item_id),'[]'::jsonb)
 INTO expected_ids FROM public.storefront_embedding_page(NULL,3) p;
 SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.stock_item_id,s.source_key),'[]'::jsonb)
 INTO expected_sources FROM public.storefront_embedding_sources(NULL,3) s;
 IF snapshot IS DISTINCT FROM jsonb_build_object('ids',expected_ids,'sources',expected_sources)
 THEN RAISE EXCEPTION 'inconsistent snapshot projection'; END IF;
 IF jsonb_array_length(snapshot->'ids')>3 THEN RAISE EXCEPTION 'page exceeds bound'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(snapshot->'sources') s
 WHERE NOT (snapshot->'ids' ? (s->>'stock_item_id')))
 THEN RAISE EXCEPTION 'out-of-page source'; END IF;
 IF public.storefront_embedding_snapshot('ffffffff-ffff-ffff-ffff-ffffffffffff',3)
 IS DISTINCT FROM '{"ids":[],"sources":[]}'::jsonb
 THEN RAISE EXCEPTION 'empty snapshot malformed'; END IF;
END $$;
RESET ROLE;
ROLLBACK;
