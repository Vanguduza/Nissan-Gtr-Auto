-- Bounded synthetic load; rolled back entirely; never run against business data.
BEGIN;
DO $$ BEGIN IF current_database()<>'gtr_bi_fixture_20261211' THEN RAISE EXCEPTION 'isolated fixture required';END IF;END $$;
SET LOCAL statement_timeout='60s';
CREATE INDEX fixture_scale_sales_posted ON public.sales_invoices(doc_type,status,posted_at);
CREATE INDEX fixture_scale_lines_invoice ON public.sales_invoice_lines(invoice_id);
INSERT INTO public.sales_invoices(id,warehouse_id,customer_id,currency,fulfillment_mode,vehicle_model_name,posted_at,status,doc_type,total,subtotal,amount_paid)
SELECT gen_random_uuid(),'00000000-0000-4000-8000-000000000001',NULL,CASE WHEN n%2=0 THEN 'USD' ELSE 'ZiG' END,'pickup','Scale fixture','2026-08-01 00:00+02'::timestamptz+make_interval(days=>n%60),'posted','invoice',10,10,10 FROM generate_series(1,100000)n;
INSERT INTO public.sales_invoice_lines(invoice_id,stock_item_id,is_core_charge,issues_stock,qty_base,line_total) SELECT id,'00000000-0000-4000-8000-000000000021',false,true,1,10 FROM public.sales_invoices WHERE vehicle_model_name='Scale fixture';
ANALYZE public.sales_invoices; ANALYZE public.sales_invoice_lines;
DO $$ DECLARE r jsonb; start_at timestamptz; sales_ms numeric; lines_ms numeric; f timestamptz:='2026-08-01 00:00+02';t timestamptz:='2026-10-01 00:00+02';BEGIN
 PERFORM set_config('fixture.auth','yes',true);PERFORM set_config('fixture.scopes','sales',true);
 start_at:=clock_timestamp();r:=public.query_staff_bi('sales',f,t,'{"dataset":"invoices","metrics":["documents","gross_total"],"group_by":["month"],"limit":100}');sales_ms:=extract(epoch FROM clock_timestamp()-start_at)*1000;
 IF (SELECT sum((x#>>'{values,documents}')::numeric) FROM jsonb_array_elements(r->'rows') x) IS DISTINCT FROM 100000 THEN RAISE EXCEPTION 'scale invoice totals';END IF;
 start_at:=clock_timestamp();r:=public.query_staff_bi('items',f,t,'{"dataset":"item_sales","metrics":["units","line_revenue"],"group_by":["oem","month"],"limit":100}');lines_ms:=extract(epoch FROM clock_timestamp()-start_at)*1000;
 IF (SELECT sum((x#>>'{values,units}')::numeric) FROM jsonb_array_elements(r->'rows') x) IS DISTINCT FROM 100000 THEN RAISE EXCEPTION 'scale physical units';END IF;
 IF sales_ms>30000 OR lines_ms>30000 THEN RAISE EXCEPTION 'scale query exceeded 30 seconds: % %',sales_ms,lines_ms;END IF;
 RAISE NOTICE 'PASS: 100000 invoices + 100000 lines; invoice aggregation % ms, item aggregation % ms',round(sales_ms,1),round(lines_ms,1);
END $$;
ROLLBACK;
