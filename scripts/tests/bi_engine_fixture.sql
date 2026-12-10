-- Isolated synthetic data only. Never apply this fixture to business data.
DO $$ BEGIN IF current_database()<>'gtr_bi_fixture_20261211' THEN RAISE EXCEPTION 'isolated BI fixture required'; END IF; END $$;
CREATE SCHEMA private; CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT CASE WHEN current_setting('fixture.auth',true)='yes' THEN '00000000-0000-4000-8000-000000000001'::uuid END $$;
CREATE FUNCTION public.is_staff() RETURNS boolean LANGUAGE sql AS $$ SELECT auth.uid() IS NOT NULL $$;
CREATE FUNCTION public.get_staff_ai_skill_data(p_skill text,p_from timestamptz,p_to timestamptz) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN IF auth.uid() IS NULL OR NOT coalesce(p_skill=ANY(string_to_array(current_setting('fixture.scopes',true),',')),false) THEN RAISE EXCEPTION 'fixture role denied'; END IF; RETURN '{}'::jsonb; END $$;
CREATE FUNCTION public._assert_ai_stores_staff() RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF NOT coalesce('warehouse'=ANY(string_to_array(current_setting('fixture.scopes',true),',')),false) THEN RAISE EXCEPTION 'warehouse denied'; END IF; END $$;
CREATE FUNCTION private.staff_module_allowed(p text) RETURNS boolean LANGUAGE sql AS $$ SELECT coalesce(p=ANY(string_to_array(current_setting('fixture.scopes',true),',')),false) $$;
CREATE FUNCTION public._line_usd_equiv(v numeric,c text,rate numeric) RETURNS numeric LANGUAGE sql AS $$ SELECT CASE WHEN c='USD' THEN v ELSE v/nullif(rate,0) END $$;
CREATE TABLE warehouses(id uuid primary key,code text,is_active bool,is_quarantine bool);
CREATE TABLE uoms(id uuid primary key,code text);
CREATE TABLE stock_items(id uuid primary key,oem_part_number text,base_uom_id uuid,reorder_point numeric);
CREATE TABLE stock_levels(stock_item_id uuid,warehouse_id uuid,quantity numeric);
CREATE TABLE stock_batches(stock_item_id uuid,warehouse_id uuid,qty_on_hand numeric,received_at timestamptz);
CREATE TABLE customers(id uuid primary key,customer_kind text,marketing_opt_in bool,created_at timestamptz);
CREATE TABLE sales_invoices(id uuid primary key,warehouse_id uuid,customer_id uuid,currency text,fulfillment_mode text,vehicle_model_name text,posted_at timestamptz,status text,doc_type text,total numeric,subtotal numeric,amount_paid numeric);
CREATE TABLE sales_invoice_lines(invoice_id uuid,stock_item_id uuid,is_core_charge bool,issues_stock bool,qty_base numeric,line_total numeric);
CREATE TABLE journal_entries(id uuid primary key,currency text,exchange_rate_applied numeric,status text,entry_date date);
CREATE TABLE chart_of_accounts(code text primary key,name text,account_type text);
CREATE TABLE journal_entry_lines(journal_entry_id uuid,account_code text,credit numeric,debit numeric);
CREATE TABLE payment_entries(currency text,tender text,posted_at timestamptz,status text,amount numeric);
CREATE TABLE suppliers(id uuid primary key,code text);
CREATE TABLE purchase_orders(id uuid primary key,supplier_id uuid,warehouse_id uuid,status text,currency text,is_blanket bool,created_at timestamptz,expected_date date);
CREATE TABLE purchase_order_lines(purchase_order_id uuid,stock_item_id uuid,uom_id uuid,currency text,qty_ordered numeric,qty_received numeric,unit_price numeric);
CREATE TABLE supplier_quotations(id uuid primary key,supplier_id uuid,status text,currency text,created_at timestamptz,valid_until date);
CREATE TABLE supplier_quotation_lines(supplier_quotation_id uuid,stock_item_id uuid,uom_id uuid,currency text,unit_price numeric);
CREATE TABLE delivery_jobs(status text,eta_at timestamptz,completed_at timestamptz,failed_at timestamptz,dispatched_at timestamptz,failure_reason_code text);
CREATE TABLE attendance_events(event_type text,occurred_at timestamptz);
CREATE TABLE employees(status text);
CREATE TABLE fleet_vehicles(status text,assigned_driver_user_id uuid);
INSERT INTO warehouses VALUES ('00000000-0000-4000-8000-000000000001','MAIN',true,false),('00000000-0000-4000-8000-000000000002','SECOND',true,false),('00000000-0000-4000-8000-000000000003','QUAR',true,true);
INSERT INTO uoms VALUES ('00000000-0000-4000-8000-000000000011','EA'),('00000000-0000-4000-8000-000000000012','L');
INSERT INTO stock_items VALUES ('00000000-0000-4000-8000-000000000021','PART-A','00000000-0000-4000-8000-000000000011',5),('00000000-0000-4000-8000-000000000022','PART-B','00000000-0000-4000-8000-000000000012',2),('00000000-0000-4000-8000-000000000023','NO-STOCK','00000000-0000-4000-8000-000000000011',1);
INSERT INTO stock_levels VALUES ('00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000001',3),('00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000002',7),('00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000003',2),('00000000-0000-4000-8000-000000000022','00000000-0000-4000-8000-000000000001',2);
INSERT INTO stock_batches VALUES ('00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000001',3,now()-interval '200 days');
INSERT INTO customers VALUES ('00000000-0000-4000-8000-000000000031','retail',true,'2026-12-01 08:00Z'),('00000000-0000-4000-8000-000000000032','trade',false,'2026-12-02 08:00Z');
INSERT INTO sales_invoices VALUES
 ('00000000-0000-4000-8000-000000000041','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000031','USD','pickup','X','2026-12-01 08:00Z','posted','invoice',100,90,50),
 ('00000000-0000-4000-8000-000000000042','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000031','USD','delivery','X','2026-12-02 08:00Z','posted','invoice',200,180,200),
 ('00000000-0000-4000-8000-000000000043','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000032','ZiG','pickup','Y','2026-12-03 08:00Z','posted','invoice',500,450,0),
 ('00000000-0000-4000-8000-000000000044','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000031','USD','pickup','X','2026-11-29 08:00Z','posted','invoice',150,140,150),
 ('00000000-0000-4000-8000-000000000045','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000031','USD','pickup','X','2026-12-02 08:00Z','posted','credit_note',20,18,0),
 ('00000000-0000-4000-8000-000000000046','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000031','USD','pickup','X','2026-12-02 08:00Z','draft','invoice',999,999,0);
INSERT INTO sales_invoice_lines VALUES ('00000000-0000-4000-8000-000000000041','00000000-0000-4000-8000-000000000021',false,true,2,100),('00000000-0000-4000-8000-000000000042','00000000-0000-4000-8000-000000000022',false,true,3,200),('00000000-0000-4000-8000-000000000043','00000000-0000-4000-8000-000000000021',false,true,5,500),('00000000-0000-4000-8000-000000000041','00000000-0000-4000-8000-000000000021',true,true,100,1000),('00000000-0000-4000-8000-000000000042','00000000-0000-4000-8000-000000000021',false,false,100,1000);
INSERT INTO chart_of_accounts VALUES ('4000','Sales','income'),('6000','Rent','expense');
INSERT INTO journal_entries VALUES ('00000000-0000-4000-8000-000000000051','USD',1,'posted','2026-12-01'),('00000000-0000-4000-8000-000000000052','ZiG',10,'posted','2026-12-02'),('00000000-0000-4000-8000-000000000053','USD',1,'posted','2026-11-30');
INSERT INTO journal_entry_lines VALUES ('00000000-0000-4000-8000-000000000051','4000',200,0),('00000000-0000-4000-8000-000000000051','6000',0,50),('00000000-0000-4000-8000-000000000052','4000',1000,0),('00000000-0000-4000-8000-000000000053','4000',99,0);
INSERT INTO payment_entries VALUES ('USD','cash','2026-12-02 08:00Z','posted',200),('ZiG','bank','2026-12-03 08:00Z','posted',500);
INSERT INTO suppliers VALUES ('00000000-0000-4000-8000-000000000061','SUP-A'),('00000000-0000-4000-8000-000000000062','SUP-B');
INSERT INTO purchase_orders VALUES ('00000000-0000-4000-8000-000000000071','00000000-0000-4000-8000-000000000061','00000000-0000-4000-8000-000000000001','approved','USD',false,'2026-12-01 08:00Z',current_date-1),('00000000-0000-4000-8000-000000000072','00000000-0000-4000-8000-000000000062','00000000-0000-4000-8000-000000000002','submitted','USD',false,'2026-12-02 08:00Z',NULL);
INSERT INTO purchase_order_lines VALUES ('00000000-0000-4000-8000-000000000071','00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000011','USD',10,4,5),('00000000-0000-4000-8000-000000000072','00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000011','USD',20,0,6);
INSERT INTO supplier_quotations VALUES ('00000000-0000-4000-8000-000000000081','00000000-0000-4000-8000-000000000061','submitted','USD','2026-12-01 08:00Z',current_date+10),('00000000-0000-4000-8000-000000000082','00000000-0000-4000-8000-000000000062','approved','USD','2026-12-02 08:00Z',current_date+10);
INSERT INTO supplier_quotation_lines VALUES ('00000000-0000-4000-8000-000000000081','00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000011','USD',5),('00000000-0000-4000-8000-000000000082','00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000011','USD',6);
INSERT INTO delivery_jobs VALUES ('pending',now()-interval '1 day',NULL,NULL,NULL,NULL),('completed',NULL,'2026-12-02 12:00Z',NULL,'2026-12-02 08:00Z',NULL),('failed',NULL,NULL,'2026-12-02 12:00Z',NULL,'failed_delivery');
INSERT INTO attendance_events VALUES ('clock_in','2026-12-01 08:00Z'),('clock_out','2026-12-01 17:00Z');
INSERT INTO employees VALUES ('active'),('inactive');
INSERT INTO fleet_vehicles VALUES ('active',NULL),('in_service','00000000-0000-4000-8000-000000000001'),('retired',NULL);
