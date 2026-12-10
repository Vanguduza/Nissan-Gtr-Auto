DO $$ DECLARE p jsonb; g jsonb; s jsonb; r jsonb; BEGIN
 IF current_database()<>'gtr_warehouse_report_fixture_20261210' THEN RAISE EXCEPTION 'isolated fixture required'; END IF;
 PERFORM set_config('fixture.role','warehouse',true);PERFORM set_config('fixture.module','yes',true);
 p:=public.kpi_stores_forecast_v1('00000000-0000-4000-8000-000000000003',now()-interval '90 days',now(),false)->'planning';
 SELECT x INTO g FROM jsonb_array_elements(p->'coverage_risk')x WHERE x->>'oem'='GROW';
 IF g IS NULL OR (g->>'review_qty')::numeric<=0 OR (g->>'lead_samples')::int<>3 OR (g->>'lead_days')::numeric<>13 OR (g->>'seasonal_index')::numeric<1.25 OR (g->>'trend_pct')::numeric<25 OR (g->>'selling_months12')::int<9 OR g->>'demand_pattern' NOT IN ('regular','variable') THEN RAISE EXCEPTION 'growth/season/lead qualification failed: %',g; END IF;
 SELECT x INTO s FROM jsonb_array_elements(p->'demand_decline')x WHERE x->>'oem'='SLOW';
 IF s IS NULL OR (s->>'sold_30d')::numeric<>1 OR (s->>'sold_previous_30d')::numeric<>20 OR (s->>'aged_units')::numeric<>30 OR s->>'demand_pattern'<>'intermittent' THEN RAISE EXCEPTION 'decline/age or nonphysical line exclusion failed: %',s; END IF;
 SELECT x INTO r FROM jsonb_array_elements(p->'purchase_pipeline')x WHERE x->>'oem'='RISK';
 IF r IS NULL OR (r->>'approved_incoming')::numeric<>20 OR (r->>'overdue_incoming')::numeric<>20 OR (r->>'unknown_uom_lines')::numeric<>1 OR r->>'review_qty' IS NOT NULL THEN RAISE EXCEPTION 'pipeline unit conversion/duplicate order guard failed: %',r; END IF;
 p:=public.kpi_stores_forecast_v1('00000000-0000-4000-8000-000000000004',now()-interval '90 days',now(),false)->'planning';
 IF (p->>'history_eligible_count')::int<>0 OR (p->>'seasonal_eligible_count')::int<>0 OR jsonb_array_length(p->'demand_growth')<>0 OR jsonb_array_length(p->'seasonal_watch')<>0 OR EXISTS(SELECT 1 FROM jsonb_array_elements(p->'coverage_risk')x WHERE x->>'review_qty' IS NOT NULL) THEN RAISE EXCEPTION 'short history incorrectly forecast: %',p; END IF;
 IF has_function_privilege('authenticated','private.warehouse_demand_planning(uuid,timestamptz)','EXECUTE') OR has_function_privilege('anon','private.warehouse_demand_planning(uuid,timestamptz)','EXECUTE') THEN RAISE EXCEPTION 'private helper exposed'; END IF;
 RAISE NOTICE 'PASS: trend, season, coverage, historical lead, order conversion/overdue/unknown units, aged stock, insufficient history, private helper access';
END $$;
