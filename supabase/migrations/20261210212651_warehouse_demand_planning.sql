-- Demand planning uses posted physical-item invoice units assigned to the warehouse.
-- Private helper is callable only by the existing authorized warehouse RPC owner.
CREATE OR REPLACE FUNCTION private.warehouse_demand_planning(p_warehouse_id uuid,p_to timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SET search_path TO public,pg_temp AS $$
WITH bounds AS (
 SELECT least(p_to,now()) AS cutoff,date_trunc('month',least(p_to,now()) AT TIME ZONE 'Africa/Harare')::date AS month_start,
  (now()-least(p_to,now())<=interval '2 days') AS current_period
), dates AS (
 SELECT b.*, (month_start-interval '24 months')::date AS history_start,(month_start+interval '1 month')::date AS target_month FROM bounds b
), history AS (
 SELECT min(i.posted_at) AS first_record FROM public.sales_invoices i,dates d
 WHERE i.warehouse_id=p_warehouse_id AND i.doc_type='invoice' AND i.status='posted' AND i.posted_at<d.cutoff
), sales AS MATERIALIZED (
 SELECT l.stock_item_id,i.posted_at, l.qty_base AS qty,
  date_trunc('month',i.posted_at AT TIME ZONE 'Africa/Harare')::date AS month
 FROM public.sales_invoice_lines l JOIN public.sales_invoices i ON i.id=l.invoice_id CROSS JOIN dates d
 WHERE i.warehouse_id=p_warehouse_id AND i.doc_type='invoice' AND i.status='posted' AND i.posted_at<d.cutoff
 AND i.posted_at>=least(d.history_start::timestamp AT TIME ZONE 'Africa/Harare',d.cutoff-interval '90 days')
 AND NOT l.is_core_charge AND l.issues_stock AND l.qty_base>0
), volume AS (
 SELECT s.stock_item_id, sum(qty) FILTER (WHERE posted_at>=cutoff-interval '30 days') AS recent,
 sum(qty) FILTER (WHERE posted_at>=cutoff-interval '60 days' AND posted_at<cutoff-interval '30 days') AS prior,
 sum(qty) FILTER (WHERE posted_at>=cutoff-interval '90 days') AS days90,
 count(DISTINCT (posted_at AT TIME ZONE 'Africa/Harare')::date) FILTER (WHERE posted_at>=cutoff-interval '90 days') AS sales_days90,
 sum(qty) FILTER (WHERE month>=history_start AND month<month_start) AS units24,
 count(DISTINCT month) FILTER (WHERE month>=history_start AND month<month_start) AS active_months,
 sum(qty) FILTER (WHERE month=(target_month-interval '1 year')::date) AS season1,
 sum(qty) FILTER (WHERE month=(target_month-interval '2 years')::date) AS season2,
 max(posted_at) AS last_sale
 FROM sales s CROSS JOIN dates GROUP BY s.stock_item_id
), monthly_item AS (
 SELECT s.stock_item_id,s.month,sum(qty) AS units FROM sales s CROSS JOIN dates d WHERE s.month>=d.month_start-interval '12 months' AND s.month<d.month_start GROUP BY s.stock_item_id,s.month
), variation AS (
 SELECT stock_item_id,count(*) AS selling_months12,sum(units) AS units12,
 CASE WHEN sum(units)>0 THEN round(sqrt(greatest(0,sum(units*units)/12-power(sum(units)/12,2)))/(sum(units)/12),2) END AS monthly_cv
 FROM monthly_item GROUP BY stock_item_id
), stock AS (
 SELECT stock_item_id,sum(quantity) AS on_hand FROM public.stock_levels WHERE warehouse_id=p_warehouse_id GROUP BY stock_item_id
), batches AS (
 SELECT stock_item_id,min(received_at) AS oldest_batch,sum(qty_on_hand) FILTER(WHERE received_at<now()-interval '180 days') AS aged_units
 FROM public.stock_batches WHERE warehouse_id=p_warehouse_id AND qty_on_hand>0 GROUP BY stock_item_id
), order_lines AS (
 SELECT l.stock_item_id,p.status::text AS status,p.expected_date,greatest(l.qty_ordered-l.qty_received,0) AS remaining,
 CASE WHEN l.uom_id=si.base_uom_id THEN 1::numeric ELSE (SELECT max(c.factor) FROM public.item_uom_conversions c WHERE c.stock_item_id=l.stock_item_id AND c.from_uom_id=l.uom_id AND c.to_uom_id=si.base_uom_id AND c.factor>0 HAVING count(*)=1) END AS factor
 FROM public.purchase_order_lines l JOIN public.purchase_orders p ON p.id=l.purchase_order_id JOIN public.stock_items si ON si.id=l.stock_item_id
 WHERE p.warehouse_id=p_warehouse_id AND p.status IN ('approved','submitted') AND NOT p.is_blanket AND l.qty_ordered>l.qty_received
), pipeline AS (
 SELECT stock_item_id,coalesce(sum(remaining*factor) FILTER(WHERE status='approved'),0) AS approved_incoming,
 coalesce(sum(remaining*factor) FILTER(WHERE status='submitted'),0) AS pending_approval,
 coalesce(sum(remaining*factor) FILTER(WHERE status='approved' AND expected_date<(now() AT TIME ZONE 'Africa/Harare')::date),0) AS overdue_incoming,
 min(expected_date) FILTER(WHERE status='approved' AND expected_date>=(now() AT TIME ZONE 'Africa/Harare')::date) AS next_due,
 count(*) FILTER(WHERE factor IS NULL) AS unknown_uom_lines,
 count(*) FILTER(WHERE status='approved' AND expected_date IS NULL) AS undated_lines
 FROM order_lines GROUP BY stock_item_id
), first_receipts AS (
 SELECT l.stock_item_id,p.id,min(r.submitted_at) AS first_receipt,p.approved_at
 FROM public.goods_receipt_lines l JOIN public.goods_receipts r ON r.id=l.goods_receipt_id JOIN public.purchase_orders p ON p.id=r.purchase_order_id CROSS JOIN dates d
 WHERE p.warehouse_id=p_warehouse_id AND r.warehouse_id=p_warehouse_id AND r.status IN ('submitted','approved') AND p.approved_at IS NOT NULL AND r.submitted_at>=p.approved_at AND r.submitted_at<d.cutoff AND r.submitted_at>=d.cutoff-interval '365 days'
 GROUP BY l.stock_item_id,p.id,p.approved_at
), lead AS (
 SELECT stock_item_id,count(*) AS lead_samples,round(percentile_cont(0.75) WITHIN GROUP(ORDER BY extract(epoch FROM first_receipt-approved_at)/86400)::numeric,1) AS lead_days FROM first_receipts GROUP BY stock_item_id
), item_ids AS (SELECT stock_item_id FROM stock UNION SELECT stock_item_id FROM volume UNION SELECT stock_item_id FROM pipeline),
 metrics AS (
 SELECT si.id AS stock_item_id,si.oem_part_number AS oem,si.description,coalesce(st.on_hand,0) AS on_hand,si.reorder_point,si.reorder_qty,
 coalesce(v.sales_days90,0) AS sales_days90,coalesce(a.selling_months12,0) AS selling_months12,a.monthly_cv,
 (h.first_record<=(d.month_start-interval '12 months') AT TIME ZONE 'Africa/Harare' AND si.created_at<=(d.month_start-interval '12 months') AT TIME ZONE 'Africa/Harare') IS TRUE AS pattern_ready,
 coalesce(v.recent,0) AS sold_30d,coalesce(v.prior,0) AS sold_previous_30d,coalesce(v.days90,0) AS sold_90d,v.last_sale,
 greatest(coalesce(v.recent,0)/30,coalesce(v.days90,0)/90) AS daily_rate,
 (h.first_record<=d.cutoff-interval '60 days' AND si.created_at<=d.cutoff-interval '60 days') IS TRUE AS trend_ready,
 (h.first_record<=d.cutoff-interval '90 days' AND si.created_at<=d.cutoff-interval '90 days') IS TRUE AS coverage_ready,
 CASE WHEN h.first_record<=d.history_start::timestamp AT TIME ZONE 'Africa/Harare' AND si.created_at<=d.history_start::timestamp AT TIME ZONE 'Africa/Harare' AND v.active_months>=8 AND v.season1>0 AND v.season2>0 AND v.units24>0 THEN round(((v.season1+v.season2)/2)/(v.units24/24),2) END AS seasonal_index,
 v.season1 AS same_month_last_year,v.season2 AS same_month_two_years_ago,v.active_months,d.target_month,d.current_period,
 coalesce(p.approved_incoming,0) AS approved_incoming,coalesce(p.pending_approval,0) AS pending_approval,coalesce(p.overdue_incoming,0) AS overdue_incoming,p.next_due,
 coalesce(p.unknown_uom_lines,0) AS unknown_uom_lines,coalesce(p.undated_lines,0) AS undated_lines,
 coalesce(l.lead_samples,0) AS lead_samples,CASE WHEN l.lead_samples>=3 THEN l.lead_days END AS lead_days,
 b.oldest_batch,b.aged_units
 FROM item_ids ids JOIN public.stock_items si ON si.id=ids.stock_item_id CROSS JOIN dates d CROSS JOIN history h
 LEFT JOIN stock st ON st.stock_item_id=si.id LEFT JOIN volume v ON v.stock_item_id=si.id LEFT JOIN variation a ON a.stock_item_id=si.id LEFT JOIN pipeline p ON p.stock_item_id=si.id LEFT JOIN lead l ON l.stock_item_id=si.id LEFT JOIN batches b ON b.stock_item_id=si.id
), derived AS (
 SELECT m.*,CASE WHEN NOT pattern_ready THEN 'insufficient_history' WHEN selling_months12=0 THEN 'no_recorded_sales' WHEN selling_months12<=5 THEN 'intermittent' WHEN selling_months12>=9 AND monthly_cv<=1 THEN 'regular' ELSE 'variable' END AS demand_pattern,CASE WHEN trend_ready AND sold_previous_30d>0 THEN round(100*(sold_30d-sold_previous_30d)/sold_previous_30d,1) END AS trend_pct,
 CASE WHEN coverage_ready AND daily_rate>0 THEN round(greatest(on_hand,0)/daily_rate,1) END AS cover_days,
 CASE WHEN seasonal_index>=1.25 THEN greatest(daily_rate, sold_90d/90*seasonal_index) ELSE daily_rate END AS planning_rate
 FROM metrics m
), recommendations AS (
 SELECT d.*,CASE WHEN current_period AND coverage_ready AND daily_rate>0 AND sales_days90>=3 AND demand_pattern NOT IN ('intermittent','no_recorded_sales') AND lead_days IS NOT NULL AND unknown_uom_lines=0 AND undated_lines=0 AND pending_approval=0 AND overdue_incoming=0 AND approved_incoming=0 THEN greatest(0,ceil(planning_rate*(lead_days+14)-greatest(on_hand,0))) END AS review_qty,
 CASE WHEN NOT trend_ready THEN 'insufficient_history' WHEN sold_previous_30d=0 AND sold_30d>0 THEN 'new_demand' WHEN sold_previous_30d>0 AND sold_30d>=sold_previous_30d*1.25 THEN 'rising' WHEN sold_previous_30d>0 AND sold_30d<=sold_previous_30d*0.75 THEN 'falling' ELSE 'stable_or_no_sales' END AS trend
 FROM derived d
), months AS (
 SELECT g.month::date AS month,CASE WHEN h.first_record<=g.month AT TIME ZONE 'Africa/Harare' THEN coalesce(sum(s.qty),0) END AS units FROM dates d CROSS JOIN history h CROSS JOIN LATERAL generate_series(d.month_start-interval '12 months',d.month_start-interval '1 month',interval '1 month') g(month) LEFT JOIN sales s ON s.month=g.month::date GROUP BY g.month,h.first_record
)
SELECT jsonb_build_object('history_first_record',(SELECT first_record FROM history),'demand_scope','Gross posted physical-item invoice units assigned to this warehouse; not net returns or unmet demand','stock_scope','Current stock and purchase pipeline, not historical snapshots','review_buffer_days',14,'monthly_units',(SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY month),'[]') FROM months m),
 'demand_growth',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (SELECT * FROM recommendations WHERE trend IN ('rising','new_demand') AND sold_30d>0 ORDER BY sold_30d DESC,stock_item_id LIMIT 25)x),
 'demand_decline',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (SELECT * FROM recommendations WHERE trend='falling' AND on_hand>0 ORDER BY sold_previous_30d-sold_30d DESC,stock_item_id LIMIT 25)x),
 'seasonal_watch',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (SELECT * FROM recommendations WHERE seasonal_index>=1.25 OR seasonal_index<=0.75 ORDER BY abs(seasonal_index-1) DESC,stock_item_id LIMIT 25)x),
 'coverage_risk',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (SELECT * FROM recommendations WHERE sold_90d>0 AND (on_hand<=0 OR cover_days<coalesce(lead_days,14)+14 OR seasonal_index>=1.25 AND on_hand<planning_rate*(coalesce(lead_days,14)+14)) ORDER BY cover_days NULLS LAST,stock_item_id LIMIT 25)x),
 'purchase_pipeline',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (SELECT * FROM recommendations WHERE approved_incoming>0 OR pending_approval>0 OR unknown_uom_lines>0 ORDER BY overdue_incoming DESC,approved_incoming DESC,stock_item_id LIMIT 25)x),
 'stocking_patterns',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (SELECT * FROM recommendations WHERE pattern_ready AND (on_hand>0 OR sold_90d>0) ORDER BY sold_90d DESC,on_hand DESC,stock_item_id LIMIT 25)x),
 'aged_stock',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (SELECT * FROM recommendations WHERE aged_units>0 AND on_hand>0 ORDER BY aged_units DESC,stock_item_id LIMIT 25)x),
 'history_eligible_count',(SELECT count(*) FROM recommendations WHERE coverage_ready),'seasonal_eligible_count',(SELECT count(*) FROM recommendations WHERE seasonal_index IS NOT NULL),'lead_eligible_count',(SELECT count(*) FROM recommendations WHERE lead_days IS NOT NULL));
$$;
REVOKE ALL ON FUNCTION private.warehouse_demand_planning(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

-- Preserve existing RPC signature, security checks and grants; add measured unit movement.
CREATE OR REPLACE FUNCTION public.kpi_stores_forecast_v1(p_warehouse_id uuid, p_from timestamp with time zone DEFAULT (now() - '90 days'::interval), p_to timestamp with time zone DEFAULT now(), p_run_abc boolean DEFAULT true) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_abc_count INT := 0;
  v_latest TIMESTAMPTZ;
  v_class_counts JSONB;
  v_tier_a JSONB;
  v_tier_c JSONB;
  v_suggestions JSONB;
  v_on_hand NUMERIC := 0;
  v_low_stock BIGINT := 0;
  v_movement JSONB;
BEGIN
  PERFORM public._assert_ai_stores_staff();
  IF p_warehouse_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.warehouses WHERE id=p_warehouse_id AND is_active AND NOT is_quarantine) THEN
    RAISE EXCEPTION 'active non-quarantine warehouse required';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to<=p_from OR p_to-p_from>interval '366 days' THEN RAISE EXCEPTION 'valid period up to 366 days required'; END IF;
  IF coalesce(auth.role(),'') <> 'service_role' AND NOT coalesce(private.staff_module_allowed('warehouse'),false) THEN RAISE EXCEPTION 'warehouse module access required'; END IF;

  IF COALESCE(p_run_abc, true) THEN
    v_abc_count := public.run_inventory_abc_classification(p_from, p_to);
  END IF;

  SELECT MAX(as_of) INTO v_latest FROM public.inventory_abc_snapshots WHERE period_start=p_from AND period_end=p_to;

  SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb ORDER BY t.abc_class), '[]'::jsonb)
  INTO v_class_counts
  FROM (
    SELECT abc_class::text, COUNT(*)::bigint AS sku_count,
           COALESCE(SUM(revenue_usd), 0)::numeric AS revenue_usd
    FROM public.inventory_abc_snapshots
    WHERE as_of = v_latest
    GROUP BY abc_class
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb), '[]'::jsonb)
  INTO v_tier_a
  FROM (
    SELECT
      s.oem_part_number AS oem,
      s.qty_sold,
      s.revenue_usd,
      COALESCE(sl.quantity, 0)::numeric AS on_hand,
      si.reorder_point,
      si.reorder_qty
    FROM public.inventory_abc_snapshots s
    JOIN public.stock_items si ON si.id = s.stock_item_id
    LEFT JOIN public.stock_levels sl
      ON sl.stock_item_id = s.stock_item_id AND sl.warehouse_id = p_warehouse_id
    WHERE s.as_of = v_latest AND s.abc_class = 'A'
    ORDER BY s.revenue_usd DESC
    LIMIT 25
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb), '[]'::jsonb)
  INTO v_tier_c
  FROM (
    SELECT
      s.oem_part_number AS oem,
      s.qty_sold,
      s.revenue_usd,
      COALESCE(sl.quantity, 0)::numeric AS on_hand
    FROM public.inventory_abc_snapshots s
    LEFT JOIN public.stock_levels sl
      ON sl.stock_item_id = s.stock_item_id AND sl.warehouse_id = p_warehouse_id
    WHERE s.as_of = v_latest
      AND s.abc_class = 'C'
      AND COALESCE(sl.quantity, 0) > 0
    ORDER BY COALESCE(sl.quantity, 0) DESC, s.revenue_usd ASC
    LIMIT 25
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb), '[]'::jsonb)
  INTO v_suggestions
  FROM (
    SELECT
      fs.id,
      si.oem_part_number AS oem,
      fs.suggested_qty,
      fs.on_hand,
      fs.horizon_days,
      fs.reason,
      fs.status::text
    FROM public.forecast_suggestions fs
    JOIN public.stock_items si ON si.id = fs.stock_item_id
    WHERE fs.warehouse_id = p_warehouse_id
      AND fs.status = 'open'
    ORDER BY fs.created_at DESC
    LIMIT 50
  ) t;

  SELECT COALESCE(SUM(sl.quantity), 0) INTO v_on_hand
  FROM public.stock_levels sl
  WHERE sl.warehouse_id = p_warehouse_id;

  SELECT COUNT(*)::bigint INTO v_low_stock
  FROM public.stock_items si
  LEFT JOIN public.stock_levels sl
    ON sl.stock_item_id = si.id AND sl.warehouse_id = p_warehouse_id
  WHERE si.reorder_point IS NOT NULL
    AND COALESCE(sl.quantity, 0) <= si.reorder_point;

  -- Posted gross unit sales are business-wide. Do not mislabel them as warehouse sales or net demand.
  WITH sales AS (
    SELECT l.stock_item_id, SUM(l.qty_base)::numeric AS qty_sold
    FROM public.sales_invoice_lines l JOIN public.sales_invoices i ON i.id=l.invoice_id
    WHERE i.doc_type='invoice' AND i.status='posted' AND i.posted_at>=p_from AND i.posted_at<p_to AND NOT l.is_core_charge
    GROUP BY l.stock_item_id
  ), stock AS (
    SELECT sl.stock_item_id, SUM(sl.quantity)::numeric AS on_hand FROM public.stock_levels sl
    WHERE sl.warehouse_id=p_warehouse_id GROUP BY sl.stock_item_id
  ), movement AS (
    SELECT si.id AS stock_item_id,si.oem_part_number AS oem,si.description,
      st.on_hand,coalesce(s.qty_sold,0) AS qty_sold,si.reorder_point,si.reorder_qty,
      CASE WHEN coalesce(s.qty_sold,0)>0 THEN round(st.on_hand/coalesce(s.qty_sold,0)*extract(epoch FROM p_to-p_from)::numeric/86400,1) END AS indicative_cover_days
    FROM stock st JOIN public.stock_items si ON si.id=st.stock_item_id LEFT JOIN sales s ON s.stock_item_id=si.id
  )
  SELECT jsonb_build_object(
    'sales_scope','business-wide posted invoice units; gross, not net of returns',
    'stock_scope','selected warehouse current stock',
    'no_sales_count',(SELECT count(*) FROM movement WHERE on_hand>0 AND qty_sold=0),
    'no_sales_stock', (SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) FROM (SELECT * FROM movement WHERE on_hand>0 AND qty_sold=0 ORDER BY on_hand DESC,stock_item_id LIMIT 25)x),
    'long_coverage_stock',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) FROM (SELECT * FROM movement WHERE on_hand>0 AND qty_sold>0 AND on_hand>qty_sold ORDER BY indicative_cover_days DESC,stock_item_id LIMIT 25)x),
    'fast_unit_movers',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) FROM (SELECT * FROM movement WHERE qty_sold>0 ORDER BY qty_sold DESC,stock_item_id LIMIT 25)x),
    'reorder_candidates',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) FROM (SELECT * FROM movement WHERE reorder_point IS NOT NULL AND on_hand<=reorder_point ORDER BY qty_sold DESC,on_hand,stock_item_id LIMIT 25)x)
  ) INTO v_movement;

  RETURN jsonb_build_object(
    'kpi_set', 'stores_forecast_v1',
    'warehouse_id', p_warehouse_id,
    'period_from', p_from,
    'period_to', p_to,
    'abc_rows_written', v_abc_count,
    'abc_as_of', v_latest,
    'abc_class_counts', v_class_counts,
    'tier_a_fast_movers', v_tier_a,
    'tier_c_slow_movers', v_tier_c,
    'open_forecast_suggestions', v_suggestions,
    'movement',v_movement,
    'planning',private.warehouse_demand_planning(p_warehouse_id,p_to),
    'warehouse_inventory', jsonb_build_object(
      'on_hand_qty', v_on_hand,
      'low_stock_count', v_low_stock
    )
  );
END;
$$;
REVOKE ALL ON FUNCTION public.kpi_stores_forecast_v1(uuid,timestamptz,timestamptz,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.kpi_stores_forecast_v1(uuid,timestamptz,timestamptz,boolean) TO authenticated,service_role;
NOTIFY pgrst,'reload schema';
