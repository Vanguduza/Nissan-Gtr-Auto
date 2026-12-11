-- Align legacy accounting date bounds with the Harare BI calendar. Keep existing role checks and grants.
CREATE OR REPLACE FUNCTION public.kpi_finance_performance_v1(p_from timestamp with time zone, p_to timestamp with time zone, p_top_expenses integer DEFAULT 8) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_from_d DATE;
  v_to_d DATE;
  v_income NUMERIC := 0;
  v_expense NUMERIC := 0;
  v_by_type JSONB;
  v_top_expenses JSONB;
  v_sales JSONB;
  v_ar JSONB;
BEGIN
  PERFORM public._assert_ai_finance_staff();
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from THEN
    RAISE EXCEPTION 'valid p_from / p_to required';
  END IF;

  v_from_d := (p_from AT TIME ZONE 'Africa/Harare')::date;
  v_to_d := ((p_to - INTERVAL '1 microsecond') AT TIME ZONE 'Africa/Harare')::date;

  SELECT COALESCE(SUM(amount_usd) FILTER (WHERE account_type = 'income'), 0),
         COALESCE(SUM(-amount_usd) FILTER (WHERE account_type = 'expense'), 0)
  INTO v_income, v_expense
  FROM public.report_profit_and_loss(v_from_d, v_to_d, NULL);

  SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb ORDER BY t.account_type, t.account_code), '[]'::jsonb)
  INTO v_by_type
  FROM (
    SELECT
      account_code,
      account_name,
      account_type::text,
      amount,
      amount_usd
    FROM public.report_profit_and_loss(v_from_d, v_to_d, NULL)
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb), '[]'::jsonb)
  INTO v_top_expenses
  FROM (
    SELECT
      account_code,
      account_name,
      (-amount_usd)::numeric AS expense_usd
    FROM public.report_profit_and_loss(v_from_d, v_to_d, NULL)
    WHERE account_type = 'expense'
    ORDER BY (-amount_usd) DESC
    LIMIT GREATEST(1, LEAST(COALESCE(p_top_expenses, 8), 25))
  ) t;

  -- Sales / AR reuse analytics helpers (admin|finance pass _assert_ai_analytics_staff)
  v_sales := public.kpi_sales_summary(p_from, p_to);
  v_ar := public.kpi_ar_aging_snapshot();

  RETURN jsonb_build_object(
    'kpi_set', 'finance_performance_v1',
    'period_from', p_from,
    'period_to', p_to,
    'accounting_from_date', v_from_d,
    'accounting_to_date', v_to_d,
    'accounting_timezone', 'Africa/Harare',
    'accounting_scope', 'Ledger entries use whole Harare calendar dates intersecting the selected period; timestamp-based sales retain the exact selected interval.',
    'income_usd', v_income,
    'expense_usd', v_expense,
    'net_profit_usd', v_income - v_expense,
    'net_margin_pct', CASE
      WHEN v_income = 0 THEN NULL
      ELSE round(((v_income - v_expense) / NULLIF(v_income, 0)) * 100, 2)
    END,
    'pnl_by_account', v_by_type,
    'top_expense_accounts', v_top_expenses,
    'sales', v_sales,
    'ar_aging', v_ar,
    'note', 'Aggregates only; tax-agnostic; no journal line dumps'
  );
END;
$$;
REVOKE ALL ON FUNCTION public.kpi_finance_performance_v1(timestamptz,timestamptz,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.kpi_finance_performance_v1(timestamptz,timestamptz,integer) TO authenticated,service_role;
