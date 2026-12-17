-- Read-only real-schema qualification. Only dataset count and success are reported.
DO $$ DECLARE d record; w uuid; n bigint; tested int:=0; BEGIN
 SELECT id INTO w FROM public.warehouses WHERE is_active AND NOT is_quarantine ORDER BY code LIMIT 1;
 FOR d IN SELECT key,value FROM jsonb_each(private.bi_catalog_v1()) LOOP
   SELECT count(*) INTO n FROM private.bi_rows_v1(d.key,now()-interval '30 days',now(),w);
   tested:=tested+1;
 END LOOP;
 IF tested<>32 THEN RAISE EXCEPTION 'unexpected dataset catalogue size: %',tested; END IF;
 IF NOT coalesce(private.bi_catalog_v1()->'customer_quotation_outcomes'->'metrics' ? 'conversation_linked_quotations',false) THEN RAISE EXCEPTION 'missing quotation attribution metric'; END IF;
 IF NOT (private.bi_catalog_v1() ? 'warehouse_replenishment_demand') OR NOT (private.bi_catalog_v1() ? 'finance_logistics_settlement') THEN RAISE EXCEPTION 'missing cross-module BI datasets'; END IF;
 IF has_function_privilege('anon','public.query_staff_bi(text,timestamptz,timestamptz,jsonb,uuid)','EXECUTE') OR has_function_privilege('anon','public.compare_staff_bi(text,timestamptz,timestamptz,jsonb,jsonb,text,text,text,uuid)','EXECUTE') OR has_function_privilege('authenticated','private.bi_rows_v1(text,timestamptz,timestamptz,uuid)','EXECUTE') THEN RAISE EXCEPTION 'unexpected BI execution privileges'; END IF;
 RAISE NOTICE 'PASS: all % governed dataset projections execute on the real database schema; raw projection access denied',tested;
END $$;
