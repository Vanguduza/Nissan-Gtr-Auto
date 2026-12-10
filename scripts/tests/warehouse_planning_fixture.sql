-- Extend the existing isolated warehouse fixture; never run on business database.
DO $$ BEGIN IF current_database()<>'gtr_warehouse_report_fixture_20261210' THEN RAISE EXCEPTION 'isolated fixture required'; END IF; END $$;
ALTER TABLE stock_items ADD COLUMN created_at timestamptz DEFAULT now()-interval '3 years', ADD COLUMN base_uom_id uuid DEFAULT '00000000-0000-4000-8000-000000000901';
ALTER TABLE sales_invoices ADD COLUMN warehouse_id uuid;
ALTER TABLE sales_invoice_lines ADD COLUMN issues_stock boolean DEFAULT true;
CREATE TABLE stock_batches(stock_item_id uuid,warehouse_id uuid,qty_on_hand numeric,received_at timestamptz);
CREATE TABLE purchase_orders(id uuid,warehouse_id uuid,status text,expected_date date,is_blanket boolean,approved_at timestamptz);
CREATE TABLE purchase_order_lines(stock_item_id uuid,purchase_order_id uuid,uom_id uuid,qty_ordered numeric,qty_received numeric);
CREATE TABLE item_uom_conversions(stock_item_id uuid,from_uom_id uuid,to_uom_id uuid,factor numeric);
CREATE TABLE goods_receipts(id uuid,purchase_order_id uuid,warehouse_id uuid,status text,submitted_at timestamptz);
CREATE TABLE goods_receipt_lines(stock_item_id uuid,goods_receipt_id uuid);
-- Two independent warehouses: ample historical data vs short history.
INSERT INTO warehouses VALUES ('00000000-0000-4000-8000-000000000003',true,false),('00000000-0000-4000-8000-000000000004',true,false);
INSERT INTO stock_items(id,oem_part_number,description,reorder_point,reorder_qty) VALUES ('00000000-0000-4000-8000-000000000301','GROW','Growing demand',0,1),('00000000-0000-4000-8000-000000000302','SLOW','Slowing demand',0,1),('00000000-0000-4000-8000-000000000303','NEW','New stock',0,1),('00000000-0000-4000-8000-000000000304','RISK','Pipeline',0,1);
INSERT INTO stock_levels VALUES ('00000000-0000-4000-8000-000000000301','00000000-0000-4000-8000-000000000003',2),('00000000-0000-4000-8000-000000000302','00000000-0000-4000-8000-000000000003',50),('00000000-0000-4000-8000-000000000303','00000000-0000-4000-8000-000000000004',2),('00000000-0000-4000-8000-000000000304','00000000-0000-4000-8000-000000000003',1);
DO $$ DECLARE m int; inv uuid; target int:=extract(month from date_trunc('month',now() AT TIME ZONE 'Africa/Harare')+interval '1 month'); BEGIN
 FOR m IN 1..25 LOOP
  inv:=gen_random_uuid();INSERT INTO sales_invoices VALUES(inv,'invoice','posted',(date_trunc('month',now() AT TIME ZONE 'Africa/Harare')-make_interval(months=>m)+interval '5 days') AT TIME ZONE 'Africa/Harare','00000000-0000-4000-8000-000000000003');
  INSERT INTO sales_invoice_lines VALUES(inv,'00000000-0000-4000-8000-000000000301',CASE WHEN extract(month from date_trunc('month',now() AT TIME ZONE 'Africa/Harare')-make_interval(months=>m))=target THEN 20 ELSE 2 END,false,true);
 END LOOP;
 FOR m IN 1..2 LOOP
  inv:=gen_random_uuid(); INSERT INTO sales_invoices VALUES(inv,'invoice','posted',now()-make_interval(days=>CASE WHEN m=1 THEN 5 ELSE 40 END),'00000000-0000-4000-8000-000000000003');
  INSERT INTO sales_invoice_lines VALUES(inv,'00000000-0000-4000-8000-000000000301',CASE WHEN m=1 THEN 30 ELSE 3 END,false,true),(inv,'00000000-0000-4000-8000-000000000302',CASE WHEN m=1 THEN 1 ELSE 20 END,false,true),(inv,'00000000-0000-4000-8000-000000000304',12,false,true),(inv,'00000000-0000-4000-8000-000000000302',999,false,false);
 END LOOP;
 inv:=gen_random_uuid();INSERT INTO sales_invoices VALUES(inv,'invoice','posted',now()-interval '1 day','00000000-0000-4000-8000-000000000004');INSERT INTO sales_invoice_lines VALUES(inv,'00000000-0000-4000-8000-000000000303',100,false,true);
END $$;
INSERT INTO stock_batches VALUES ('00000000-0000-4000-8000-000000000302','00000000-0000-4000-8000-000000000003',30,now()-interval '200 days');
DO $$ DECLARE i int; po uuid; gr uuid; BEGIN FOR i IN 1..3 LOOP po:=gen_random_uuid();gr:=gen_random_uuid();INSERT INTO purchase_orders VALUES(po,'00000000-0000-4000-8000-000000000003','approved',current_date-70,false,now()-interval '90 days');INSERT INTO purchase_order_lines VALUES('00000000-0000-4000-8000-000000000301',po,'00000000-0000-4000-8000-000000000901',10,10);INSERT INTO goods_receipts VALUES(gr,po,'00000000-0000-4000-8000-000000000003','submitted',now()-interval '90 days'+make_interval(days=>8+i*2));INSERT INTO goods_receipt_lines VALUES('00000000-0000-4000-8000-000000000301',gr);END LOOP;END $$;
INSERT INTO purchase_orders VALUES ('00000000-0000-4000-8000-000000000801','00000000-0000-4000-8000-000000000003','approved',current_date-1,false,now()-interval '10 days'),('00000000-0000-4000-8000-000000000802','00000000-0000-4000-8000-000000000003','submitted',current_date+1,false,NULL),('00000000-0000-4000-8000-000000000803','00000000-0000-4000-8000-000000000003','cancelled',current_date+1,false,NULL);
INSERT INTO item_uom_conversions VALUES ('00000000-0000-4000-8000-000000000304','00000000-0000-4000-8000-000000000902','00000000-0000-4000-8000-000000000901',10);
INSERT INTO purchase_order_lines VALUES ('00000000-0000-4000-8000-000000000304','00000000-0000-4000-8000-000000000801','00000000-0000-4000-8000-000000000902',3,1),('00000000-0000-4000-8000-000000000304','00000000-0000-4000-8000-000000000802','00000000-0000-4000-8000-000000000903',2,0),('00000000-0000-4000-8000-000000000304','00000000-0000-4000-8000-000000000803','00000000-0000-4000-8000-000000000901',1000,0);
