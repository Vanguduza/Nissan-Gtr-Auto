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
