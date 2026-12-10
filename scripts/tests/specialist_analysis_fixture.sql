-- Run only after the two isolated warehouse fixture setup scripts.
DO $$ BEGIN IF current_database()<>'gtr_warehouse_report_fixture_20261210' THEN RAISE EXCEPTION 'isolated fixture required'; END IF; END $$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT CASE WHEN current_setting('fixture.auth',true)='yes' THEN '00000000-0000-4000-8000-000000000001'::uuid END $$;
CREATE FUNCTION public.get_staff_ai_skill_data(p_skill text,p_from timestamptz,p_to timestamptz) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN IF auth.uid() IS NULL OR p_skill IS DISTINCT FROM current_setting('fixture.skill',true) THEN RAISE EXCEPTION 'fixture skill denied'; END IF; RETURN jsonb_build_object('skill',p_skill,'from',p_from,'to',p_to,'data','{}'::jsonb); END $$;
CREATE FUNCTION public.kpi_finance_performance_v1(timestamptz,timestamptz,integer) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"income_usd":100,"expense_usd":60,"net_profit_usd":40,"net_margin_pct":40}'::jsonb $$;
CREATE TABLE public.customers(id uuid primary key);
ALTER TABLE sales_invoices ADD COLUMN customer_id uuid,ADD COLUMN currency text;
ALTER TABLE sales_invoice_lines ADD COLUMN line_total numeric;
CREATE TABLE public.attendance_events(employee_id uuid,occurred_at timestamptz);
CREATE TABLE public.delivery_jobs(status text,eta_at timestamptz,dispatched_at timestamptz,completed_at timestamptz);
CREATE TABLE public.fleet_vehicles(status text,assigned_driver_user_id uuid);
INSERT INTO customers VALUES ('00000000-0000-4000-8000-000000000991');
INSERT INTO sales_invoices(id,doc_type,status,posted_at,warehouse_id,customer_id,currency) VALUES ('00000000-0000-4000-8000-000000000992','invoice','posted',now()-interval '2 days','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000991','USD'),('00000000-0000-4000-8000-000000000993','invoice','posted',now()-interval '1 day','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000991','ZiG'),('00000000-0000-4000-8000-000000000994','credit_note','posted',now()-interval '1 day','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000991','USD');
INSERT INTO stock_items(id,oem_part_number,description) VALUES ('00000000-0000-4000-8000-000000000995','EXACT-TEST','Exact test part');
INSERT INTO stock_levels VALUES ('00000000-0000-4000-8000-000000000995','00000000-0000-4000-8000-000000000003',11),('00000000-0000-4000-8000-000000000995','00000000-0000-4000-8000-000000000002',2);
INSERT INTO sales_invoice_lines(invoice_id,stock_item_id,qty_base,is_core_charge,issues_stock,line_total) VALUES ('00000000-0000-4000-8000-000000000992','00000000-0000-4000-8000-000000000995',2,false,true,20),('00000000-0000-4000-8000-000000000993','00000000-0000-4000-8000-000000000995',3,false,true,150),('00000000-0000-4000-8000-000000000994','00000000-0000-4000-8000-000000000995',1,false,true,10);
INSERT INTO attendance_events VALUES ('00000000-0000-4000-8000-000000000991',now()-interval '1 day'),('00000000-0000-4000-8000-000000000991',now()-interval '1 day');
INSERT INTO delivery_jobs VALUES ('pending',now()-interval '1 hour',NULL,NULL),('dispatched',NULL,now()-interval '2 hours',NULL),('completed',NULL,now()-interval '1 day 4 hours',now()-interval '1 day');
INSERT INTO fleet_vehicles VALUES ('active',NULL),('in_service','00000000-0000-4000-8000-000000000991'),('retired',NULL);
