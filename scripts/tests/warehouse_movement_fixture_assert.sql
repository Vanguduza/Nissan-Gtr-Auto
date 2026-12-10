DO $$ DECLARE d jsonb; BEGIN
 IF current_database()<>'gtr_warehouse_report_fixture_20261210' THEN RAISE EXCEPTION 'isolated fixture required'; END IF;
 PERFORM set_config('fixture.role','warehouse',true); PERFORM set_config('fixture.module','yes',true);
 d:=public.kpi_stores_forecast_v1('00000000-0000-4000-8000-000000000001','2026-11-01','2026-12-01',false);
 IF d#>>'{movement,no_sales_count}' IS DISTINCT FROM '1' OR d#>>'{movement,no_sales_stock,0,oem}' IS DISTINCT FROM 'UNSOLD' OR d#>>'{movement,fast_unit_movers,0,oem}' IS DISTINCT FROM 'FAST' OR d#>>'{movement,fast_unit_movers,0,qty_sold}' IS DISTINCT FROM '20' OR d#>>'{movement,long_coverage_stock,0,oem}' IS DISTINCT FROM 'LONG' OR d#>>'{movement,reorder_candidates,0,oem}' IS DISTINCT FROM 'FAST' THEN RAISE EXCEPTION 'movement evidence wrong: %',d->'movement'; END IF;
 IF jsonb_array_length(d->'abc_class_counts')<>0 THEN RAISE EXCEPTION 'stale ABC snapshot'; END IF;
 PERFORM set_config('fixture.module','no',true);
 BEGIN PERFORM public.kpi_stores_forecast_v1('00000000-0000-4000-8000-000000000001','2026-11-01','2026-12-01',false); RAISE EXCEPTION 'unauthorized success'; EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE '%warehouse module access required%' THEN RAISE; END IF; END;
 RAISE NOTICE 'PASS: posted movement, no-sale stock, coverage, reorder, period isolation, module guard';
END $$;
