CREATE FUNCTION public.get_pos_quotation_document(p_quotation_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  payload jsonb;
BEGIN
  IF NOT COALESCE(public.has_staff_role(ARRAY['admin', 'sales', 'finance']::public.staff_role[]), false) THEN
    RAISE EXCEPTION 'quotation document requires admin, sales, or finance role' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'number', q.document_number,
    'currency', q.currency,
    'issuedOn', (q.created_at AT TIME ZONE 'Africa/Harare')::date,
    'validUntil', q.valid_until,
    'status', CASE
      WHEN q.status IN ('issued', 'sent') AND q.valid_until < (now() AT TIME ZONE 'Africa/Harare')::date
        THEN 'expired'
      ELSE q.status::text
    END,
    'customer', c.display_name,
    'total', detail.total,
    'lines', detail.lines
  )
  INTO payload
  FROM public.pos_quotations q
  LEFT JOIN public.customers c ON c.id = q.customer_id
  CROSS JOIN LATERAL (
    SELECT round(sum(l.line_total), 2)::text AS total,
      jsonb_agg(jsonb_build_object(
        'description', left(COALESCE(i.description, 'Product'), 240),
        'quantity', trim_scale(l.qty)::text,
        'unitPrice', round(l.unit_price, 2)::text,
        'amount', round(l.line_total, 2)::text
      ) ORDER BY l.sort_order, l.id) AS lines
    FROM public.pos_quotation_lines l
    JOIN public.stock_items i ON i.id = l.stock_item_id
    WHERE l.quotation_id = q.id
  ) detail
  WHERE q.id = p_quotation_id;

  RETURN payload;
END;
$$;

REVOKE ALL ON FUNCTION public.get_pos_quotation_document(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_pos_quotation_document(uuid) TO authenticated;
