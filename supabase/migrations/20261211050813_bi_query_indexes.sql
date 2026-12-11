-- Existing posted sales, payment and ledger indexes are retained. Cover missing date predicates used by BI.
CREATE INDEX IF NOT EXISTS bi_purchase_orders_created_idx ON public.purchase_orders(created_at);
CREATE INDEX IF NOT EXISTS bi_supplier_quotations_created_idx ON public.supplier_quotations(created_at);
CREATE INDEX IF NOT EXISTS bi_attendance_occurred_idx ON public.attendance_events(occurred_at);
CREATE INDEX IF NOT EXISTS bi_delivery_outcome_at_idx ON public.delivery_jobs((CASE WHEN status='completed' THEN completed_at ELSE failed_at END)) WHERE status IN ('completed','failed');
