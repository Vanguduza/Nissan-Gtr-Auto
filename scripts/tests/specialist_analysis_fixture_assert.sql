DO $$ DECLARE d jsonb; skill text; f timestamptz:=now()-interval '7 days'; t timestamptz:=now(); BEGIN
 IF current_database()<>'gtr_warehouse_report_fixture_20261210' THEN RAISE EXCEPTION 'isolated fixture required'; END IF;
 PERFORM set_config('fixture.auth','yes',true); PERFORM set_config('fixture.module','yes',true); PERFORM set_config('fixture.role','warehouse',true);
 FOREACH skill IN ARRAY ARRAY['finance','marketing','hr','sales','items','stock','procurement','logistics','fleet','business'] LOOP
  PERFORM set_config('fixture.skill',skill,true); d:=public.get_staff_ai_skill_analysis_data(skill,f,t)->'data';
  CASE skill WHEN 'finance' THEN IF d->>'previous_net_profit_usd' IS DISTINCT FROM '40' THEN RAISE EXCEPTION 'finance'; END IF;
  WHEN 'marketing' THEN IF d->>'identified_buyers' IS DISTINCT FROM '1' OR d->>'repeat_buyers' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'marketing %',d; END IF;
  WHEN 'hr' THEN IF d->>'recorded_employee_days' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'hr'; END IF;
  WHEN 'sales','items' THEN IF d->>'posted_credit_notes' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'credit notes'; END IF;
  WHEN 'stock' THEN IF d->>'aged_batch_item_count' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'stock'; END IF;
  WHEN 'procurement' THEN IF d->>'overdue_approved_orders' IS DISTINCT FROM '1' OR d->>'outstanding_submitted_orders' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'procurement %',d; END IF;
  WHEN 'logistics' THEN IF d->>'open_past_eta' IS DISTINCT FROM '1' OR d->>'open_without_eta' IS DISTINCT FROM '1' OR (d->>'median_dispatch_to_completion_hours')::numeric IS DISTINCT FROM 4 THEN RAISE EXCEPTION 'logistics %',d; END IF;
  WHEN 'fleet' THEN IF d->>'nonretired_unassigned' IS DISTINCT FROM '1' OR d->>'nonretired_assigned' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'fleet'; END IF;
  ELSE NULL; END CASE;
 END LOOP;
 PERFORM set_config('fixture.skill','sales',true);d:=public.get_staff_ai_part_evidence('sales',f,t,'exact-test');
 IF d->>'status' IS DISTINCT FROM 'found' OR (d->>'sold_units')::numeric IS DISTINCT FROM 5 OR jsonb_array_length(d->'revenue_by_currency') IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'sales exact part %',d; END IF;
 PERFORM set_config('fixture.skill','stock',true);d:=public.get_staff_ai_part_evidence('stock',f,t,'EXACT-TEST');
 IF (d->>'saleable_qty')::numeric IS DISTINCT FROM 11 OR (d->>'quarantine_qty')::numeric IS DISTINCT FROM 2 OR d?'sold_units' THEN RAISE EXCEPTION 'stock exact part %',d; END IF;
 d:=public.get_staff_ai_part_evidence('warehouse',f,t,'EXACT-TEST','00000000-0000-4000-8000-000000000003');IF (d->>'saleable_qty')::numeric IS DISTINCT FROM 11 OR (d->>'sold_units')::numeric IS DISTINCT FROM 5 THEN RAISE EXCEPTION 'warehouse exact part %',d; END IF;
 d:=public.get_staff_ai_part_evidence('stock',f,t,'UNKNOWN');IF d->>'status' IS DISTINCT FROM 'not_found' THEN RAISE EXCEPTION 'not found'; END IF;
 BEGIN PERFORM public.get_staff_ai_skill_analysis_data('finance',f,t);RAISE EXCEPTION 'unexpected access';EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'fixture skill denied' THEN RAISE; END IF; END;
 BEGIN PERFORM public.get_staff_ai_part_evidence('sales',f,t,'EXACT-TEST');RAISE EXCEPTION 'unexpected access';EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'fixture skill denied' THEN RAISE; END IF; END;
 PERFORM set_config('fixture.auth','no',true);BEGIN PERFORM public.get_staff_ai_skill_analysis_data('stock',f,t);RAISE EXCEPTION 'unexpected access';EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'staff session required' THEN RAISE; END IF; END;
 IF has_function_privilege('anon','public.get_staff_ai_skill_analysis_data(text,timestamptz,timestamptz)','EXECUTE') OR has_function_privilege('anon','public.get_staff_ai_part_evidence(text,timestamptz,timestamptz,text,uuid)','EXECUTE') THEN RAISE EXCEPTION 'anonymous grant'; END IF;
 RAISE NOTICE 'PASS: ten specialist evidence branches, exact part sales/stock/warehouse, currency separation, missing part, cross-module denial and anonymous denial';
END $$;
