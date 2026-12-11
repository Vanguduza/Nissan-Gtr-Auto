DO $$ DECLARE f timestamptz:='2026-12-01 00:00+02'; t timestamptz:='2026-12-04 00:00+02'; r jsonb; cube jsonb; BEGIN
 IF current_database()<>'gtr_bi_fixture_20261211' THEN RAISE EXCEPTION 'isolated fixture required'; END IF;
 PERFORM set_config('fixture.auth','yes',true);PERFORM set_config('fixture.scopes','finance',true);
 r:=public.kpi_finance_performance_v1(f,t,8);
 cube:=public.query_staff_bi('finance',f,t,'{"dataset":"profit_loss","metrics":["income","expenses","net_profit"]}');
 IF r->>'accounting_from_date' IS DISTINCT FROM '2026-12-01' OR r->>'accounting_to_date' IS DISTINCT FROM '2026-12-03' OR (r->>'net_profit_usd')::numeric IS DISTINCT FROM 250 OR (r->>'income_usd')::numeric IS DISTINCT FROM (cube#>>'{rows,0,values,income}')::numeric OR (r->>'expense_usd')::numeric IS DISTINCT FROM (cube#>>'{rows,0,values,expenses}')::numeric OR (r->>'net_profit_usd')::numeric IS DISTINCT FROM (cube#>>'{rows,0,values,net_profit}')::numeric THEN RAISE EXCEPTION 'accounting calendar mismatch: %',r; END IF;
 r:=public.kpi_finance_performance_v1('2026-12-01 23:00+02','2026-12-02 01:00+02',8);
 IF r->>'accounting_from_date' IS DISTINCT FROM '2026-12-01' OR r->>'accounting_to_date' IS DISTINCT FROM '2026-12-02' THEN RAISE EXCEPTION 'partial interval disclosure';END IF;
 RAISE NOTICE 'PASS: legacy P&L reconciles with BI on Harare calendar dates, including month boundary and partial interval disclosure';
END $$;
