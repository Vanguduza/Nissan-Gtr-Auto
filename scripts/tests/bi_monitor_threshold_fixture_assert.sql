-- Only synthetic fixture data; no production rows or credentials.
DO $$
DECLARE saved uuid; monitor uuid; r jsonb; actual text; f timestamptz:='2026-12-01 00:00+02'; t timestamptz:='2026-12-04 00:00+02'; slot timestamptz:='2026-12-04 06:00+02'; test record; q jsonb;
BEGIN
 IF current_database()<>'gtr_bi_fixture_20261211' THEN RAISE EXCEPTION 'isolated fixture required'; END IF;
 PERFORM set_config('fixture.auth','yes',true); PERFORM set_config('fixture.actor','00000000-0000-4000-8000-000000000001',true); PERFORM set_config('fixture.scopes','business,sales,finance,analytics,warehouse',true);
 FOR test IN SELECT * FROM (VALUES
 ('clear', '{"dataset":"invoices","metrics":["gross_total"],"having":[{"metric":"gross_total","op":"gt","value":1000}]}'::jsonb),
 ('attention', '{"dataset":"invoices","metrics":["gross_total"],"having":[{"metric":"gross_total","op":"gt","value":250}]}'::jsonb),
 ('incomplete', '{"dataset":"invoices","metrics":["gross_total"],"filters":[{"field":"currency","op":"eq","value":"ZZZ"}],"having":[{"metric":"gross_total","op":"gt","value":1000}]}'::jsonb)
 ) AS cases(expected,query) LOOP
 saved:=public.save_staff_bi_workspace('business',f,t,'query','Threshold fixture',jsonb_build_object('query',test.query));
 monitor:=public.create_staff_bi_monitor(saved,'daily',3);
 UPDATE private.bi_monitor_rules SET next_run=slot WHERE id=monitor;
 r:=private.sweep_bi_monitors(slot);
 IF (r->>'failed')::int<>0 OR (r->>'completed')::int<>1 THEN RAISE EXCEPTION 'sweep failed: %',r; END IF;
 SELECT status INTO actual FROM private.bi_monitor_runs WHERE rule_id=monitor;
 IF actual IS DISTINCT FROM test.expected THEN RAISE EXCEPTION 'expected %, got %',test.expected,actual; END IF;
 IF actual='clear' AND NOT EXISTS(SELECT 1 FROM private.bi_monitor_runs WHERE rule_id=monitor AND result#>>'{threshold_evidence,complete}'='true') THEN RAISE EXCEPTION 'missing clear evidence'; END IF;
 PERFORM public.delete_staff_bi_monitor(monitor); PERFORM public.delete_staff_bi_workspace(saved);
 END LOOP;
 -- Incomplete observations must never turn into a clear result.
 UPDATE public.sales_invoices SET total=NULL WHERE id='00000000-0000-4000-8000-000000000041';
 q:='{"dataset":"invoices","metrics":["gross_total"],"having":[{"metric":"gross_total","op":"gt","value":1000}]}'::jsonb;
 saved:=public.save_staff_bi_workspace('business',f,t,'query','Partial evidence fixture',jsonb_build_object('query',q));
 monitor:=public.create_staff_bi_monitor(saved,'daily',3);
 UPDATE private.bi_monitor_rules SET next_run=slot WHERE id=monitor;
 r:=private.sweep_bi_monitors(slot);
 SELECT status INTO actual FROM private.bi_monitor_runs WHERE rule_id=monitor;
 IF actual IS DISTINCT FROM 'incomplete' THEN RAISE EXCEPTION 'partial observation expected incomplete, got %',actual; END IF;
 PERFORM public.delete_staff_bi_monitor(monitor); PERFORM public.delete_staff_bi_workspace(saved);
 UPDATE public.sales_invoices SET total=100 WHERE id='00000000-0000-4000-8000-000000000041';
 RAISE NOTICE 'PASS: threshold clear, attention, absent and partial evidence';
END $$;
