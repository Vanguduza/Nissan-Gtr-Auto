DO $$ BEGIN IF current_database()<>'gtr_bi_fixture_20261211' THEN RAISE EXCEPTION 'isolated fixture required'; END IF; END $$;
ALTER TABLE public.stock_batches ADD COLUMN currency text DEFAULT 'USD', ADD COLUMN unit_cost numeric DEFAULT 5;
ALTER TABLE public.sales_invoice_lines ADD COLUMN qty_fulfilled numeric DEFAULT 0, ADD COLUMN unit_cost_basis numeric, ADD COLUMN cost_total_basis numeric DEFAULT 0;
UPDATE public.sales_invoice_lines SET qty_fulfilled=qty_base,unit_cost_basis=5,cost_total_basis=qty_base*5 WHERE invoice_id='00000000-0000-4000-8000-000000000041' AND NOT is_core_charge AND issues_stock;
INSERT INTO public.sales_invoice_lines(invoice_id,stock_item_id,is_core_charge,issues_stock,qty_base,line_total) VALUES ('00000000-0000-4000-8000-000000000045','00000000-0000-4000-8000-000000000021',false,true,1,20);
