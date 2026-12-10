-- Read-only, purpose-limited analytical datasets. Reuse the existing staff/module gate.
CREATE OR REPLACE FUNCTION public.get_staff_ai_skill_analysis_data(p_skill text,p_from timestamptz,p_to timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE e jsonb; extra jsonb:='{}'; prev jsonb;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'staff session required'; END IF;
 e:=public.get_staff_ai_skill_data(p_skill,p_from,p_to);
 CASE p_skill
 WHEN 'finance' THEN
  prev:=public.kpi_finance_performance_v1(p_from-(p_to-p_from),p_from,8);
  extra:=jsonb_build_object('previous_income_usd',prev->'income_usd','previous_expense_usd',prev->'expense_usd','previous_net_profit_usd',prev->'net_profit_usd','previous_net_margin_pct',prev->'net_margin_pct');
 WHEN 'marketing' THEN
  WITH buyers AS (SELECT i.customer_id,count(*) n FROM public.sales_invoices i JOIN public.customers c ON c.id=i.customer_id WHERE i.doc_type='invoice' AND i.status='posted' AND i.posted_at>=p_from AND i.posted_at<p_to GROUP BY i.customer_id)
  SELECT jsonb_build_object('identified_buyers',count(*),'repeat_buyers',count(*) FILTER(WHERE n>=2),'single_purchase_buyers',count(*) FILTER(WHERE n=1)) INTO extra FROM buyers;
 WHEN 'hr' THEN
  SELECT jsonb_build_object('recorded_attendance_days',count(DISTINCT (occurred_at AT TIME ZONE 'Africa/Harare')::date),'recorded_employee_days',count(DISTINCT (employee_id,(occurred_at AT TIME ZONE 'Africa/Harare')::date))) INTO extra FROM public.attendance_events WHERE occurred_at>=p_from AND occurred_at<p_to;
 WHEN 'sales','items' THEN
  SELECT jsonb_build_object('posted_credit_notes',count(*)) INTO extra FROM public.sales_invoices WHERE doc_type='credit_note' AND status='posted' AND posted_at>=p_from AND posted_at<p_to;
 WHEN 'stock' THEN
  SELECT jsonb_build_object('aged_batch_item_count',count(DISTINCT b.stock_item_id)) INTO extra FROM public.stock_batches b JOIN public.warehouses w ON w.id=b.warehouse_id WHERE w.is_active AND NOT w.is_quarantine AND b.qty_on_hand>0 AND b.received_at<now()-interval '180 days';
 WHEN 'procurement' THEN
  WITH outstanding AS (SELECT p.* FROM public.purchase_orders p WHERE p.status IN ('approved','submitted') AND NOT p.is_blanket AND EXISTS(SELECT 1 FROM public.purchase_order_lines l WHERE l.purchase_order_id=p.id AND l.qty_received<l.qty_ordered))
  SELECT jsonb_build_object('outstanding_approved_orders',count(*) FILTER(WHERE status='approved'),'outstanding_submitted_orders',count(*) FILTER(WHERE status='submitted'),'overdue_approved_orders',count(*) FILTER(WHERE status='approved' AND expected_date<(now() AT TIME ZONE 'Africa/Harare')::date),'undated_approved_orders',count(*) FILTER(WHERE status='approved' AND expected_date IS NULL)) INTO extra FROM outstanding;
 WHEN 'logistics' THEN
  SELECT jsonb_build_object('open_past_eta',count(*) FILTER(WHERE status IN ('pending','dispatched') AND eta_at<now()),'open_without_eta',count(*) FILTER(WHERE status IN ('pending','dispatched') AND eta_at IS NULL),'completed_with_dispatch_time',count(*) FILTER(WHERE status='completed' AND completed_at>=p_from AND completed_at<p_to AND dispatched_at IS NOT NULL AND completed_at>=dispatched_at),'median_dispatch_to_completion_hours',round((percentile_cont(0.5) WITHIN GROUP(ORDER BY extract(epoch FROM completed_at-dispatched_at)/3600) FILTER(WHERE status='completed' AND completed_at>=p_from AND completed_at<p_to AND dispatched_at IS NOT NULL AND completed_at>=dispatched_at))::numeric,2)) INTO extra FROM public.delivery_jobs;
 WHEN 'fleet' THEN
  SELECT jsonb_build_object('nonretired_unassigned',count(*) FILTER(WHERE status<>'retired' AND assigned_driver_user_id IS NULL),'nonretired_assigned',count(*) FILTER(WHERE status<>'retired' AND assigned_driver_user_id IS NOT NULL)) INTO extra FROM public.fleet_vehicles;
 ELSE NULL;
 END CASE;
 RETURN e||jsonb_build_object('data',coalesce(e->'data','{}'::jsonb)||extra,'evidence_version','specialist-v2','as_of',now());
END $$;
REVOKE ALL ON FUNCTION public.get_staff_ai_skill_analysis_data(text,timestamptz,timestamptz) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_staff_ai_skill_analysis_data(text,timestamptz,timestamptz) TO authenticated;

-- Exact part-number queries are not restricted to the top-five sales list. No arbitrary SQL or broad record access.
CREATE OR REPLACE FUNCTION public.get_staff_ai_part_evidence(p_skill text,p_from timestamptz,p_to timestamptz,p_oem text,p_warehouse_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE item uuid; matches bigint; result jsonb;
BEGIN
 IF auth.uid() IS NULL OR p_skill NOT IN ('sales','items','stock','warehouse') THEN RAISE EXCEPTION 'part lookup not allowed'; END IF;
 IF p_oem IS NULL OR p_oem !~ '^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,63}$' THEN RAISE EXCEPTION 'invalid part number'; END IF;
 IF p_skill='warehouse' THEN
   PERFORM public._assert_ai_stores_staff();
   IF NOT coalesce(private.staff_module_allowed('warehouse'),false) OR NOT EXISTS(SELECT 1 FROM public.warehouses w WHERE w.id=p_warehouse_id AND w.is_active AND NOT w.is_quarantine) OR p_from IS NULL OR p_to IS NULL OR p_to<=p_from OR p_to-p_from>interval '366 days' THEN RAISE EXCEPTION 'warehouse scope required'; END IF;
 ELSE PERFORM public.get_staff_ai_skill_data(p_skill,p_from,p_to); END IF;
 SELECT count(*),min(id::text)::uuid INTO matches,item FROM public.stock_items WHERE upper(oem_part_number)=upper(p_oem);
 IF matches<>1 THEN RETURN jsonb_build_object('status',CASE WHEN matches=0 THEN 'not_found' ELSE 'ambiguous' END,'oem',p_oem); END IF;
 IF p_skill='warehouse' THEN
  SELECT jsonb_build_object('saleable_qty',(SELECT coalesce(sum(quantity),0) FROM public.stock_levels WHERE stock_item_id=item AND warehouse_id=p_warehouse_id),'sold_units',(SELECT coalesce(sum(l.qty_base),0) FROM public.sales_invoice_lines l JOIN public.sales_invoices i ON i.id=l.invoice_id WHERE l.stock_item_id=item AND NOT l.is_core_charge AND l.issues_stock AND i.warehouse_id=p_warehouse_id AND i.doc_type='invoice' AND i.status='posted' AND i.posted_at>=p_from AND i.posted_at<p_to)) INTO result;
 ELSIF p_skill='stock' THEN
  SELECT jsonb_build_object('saleable_qty',coalesce(sum(l.quantity) FILTER(WHERE w.is_active AND NOT w.is_quarantine),0),'quarantine_qty',coalesce(sum(l.quantity) FILTER(WHERE w.is_active AND w.is_quarantine),0)) INTO result FROM public.stock_levels l JOIN public.warehouses w ON w.id=l.warehouse_id WHERE l.stock_item_id=item;
 ELSE
  SELECT jsonb_build_object('sold_units',coalesce(sum(l.qty_base),0),'invoice_count',count(DISTINCT i.id),'revenue_by_currency',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY currency) FROM (SELECT i2.currency::text currency,sum(l2.line_total) revenue FROM public.sales_invoice_lines l2 JOIN public.sales_invoices i2 ON i2.id=l2.invoice_id WHERE l2.stock_item_id=item AND NOT l2.is_core_charge AND i2.doc_type='invoice' AND i2.status='posted' AND i2.posted_at>=p_from AND i2.posted_at<p_to GROUP BY i2.currency)x),'[]'::jsonb)) INTO result FROM public.sales_invoice_lines l JOIN public.sales_invoices i ON i.id=l.invoice_id WHERE l.stock_item_id=item AND NOT l.is_core_charge AND i.doc_type='invoice' AND i.status='posted' AND i.posted_at>=p_from AND i.posted_at<p_to;
 END IF;
 RETURN result||jsonb_build_object('status','found','oem',p_oem);
END $$;
REVOKE ALL ON FUNCTION public.get_staff_ai_part_evidence(text,timestamptz,timestamptz,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_staff_ai_part_evidence(text,timestamptz,timestamptz,text,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
