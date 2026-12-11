DO $$ DECLARE r jsonb; v jsonb; f timestamptz:='2026-12-01 00:00+02'; t timestamptz:='2026-12-04 00:00+02'; BEGIN
 IF current_database()<>'gtr_bi_fixture_20261211' THEN RAISE EXCEPTION 'isolated fixture required'; END IF;
 PERFORM set_config('fixture.auth','yes',true);PERFORM set_config('fixture.scopes','business,sales,finance,marketing,hr,stock,warehouse,procurement,logistics,fleet',true);
 r:=public.query_staff_bi('sales',f,t,'{"dataset":"net_sales","metrics":["gross_total","credit_total","net_total","invoices"]}');SELECT x INTO v FROM jsonb_array_elements(r->'rows') x WHERE x#>>'{group,currency}'='USD';
 IF (v#>>'{values,net_total}')::numeric IS DISTINCT FROM 280 OR (v#>>'{values,credit_total}')::numeric IS DISTINCT FROM 20 OR (v#>>'{values,gross_total}')::numeric IS DISTINCT FROM 300 THEN RAISE EXCEPTION 'net sales %',r;END IF;
 r:=public.query_staff_bi('items',f,t,'{"dataset":"net_item_sales","metrics":["sold_units","returned_units","net_units","net_revenue"],"group_by":["oem"],"filters":[{"field":"oem","op":"eq","value":"PART-A"}]}');SELECT x INTO v FROM jsonb_array_elements(r->'rows') x WHERE x#>>'{group,currency}'='USD';
 IF (v#>>'{values,net_units}')::numeric IS DISTINCT FROM 1 OR (v#>>'{values,net_revenue}')::numeric IS DISTINCT FROM 80 THEN RAISE EXCEPTION 'net item %',r;END IF;
 r:=public.query_staff_bi('finance',f,t,'{"dataset":"inventory_cost","metrics":["costed_units","recorded_value","unpriced_units"]}');IF (r#>>'{rows,0,values,recorded_value}')::numeric IS DISTINCT FROM 15 THEN RAISE EXCEPTION 'recorded inventory value %',r;END IF;
 r:=public.query_staff_bi('finance',f,t,'{"dataset":"item_cost_evidence","metrics":["physical_lines","fully_costed_lines","review_lines"]}');IF (r#>>'{rows,0,values,physical_lines}')::numeric IS DISTINCT FROM 3 OR (r#>>'{rows,0,values,fully_costed_lines}')::numeric IS DISTINCT FROM 1 OR (r#>>'{rows,0,values,review_lines}')::numeric IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'cost evidence quality %',r;END IF;
 BEGIN PERFORM public.query_staff_bi('sales',f,t,'{"dataset":"inventory_cost","metrics":["recorded_value"]}');RAISE EXCEPTION 'unexpected success';EXCEPTION WHEN OTHERS THEN IF SQLERRM='unexpected success' THEN RAISE; END IF;END;
 IF (SELECT count(*) FROM jsonb_object_keys(private.bi_catalog_v1()))<>29 THEN RAISE EXCEPTION 'catalogue count';END IF;
 RAISE NOTICE 'PASS: net sales, physical returns, costed inventory, cost-capture coverage and finance access gate';
END $$;
