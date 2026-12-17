-- Staff-controlled access to the exact issued quotation in a verified customer account.
CREATE FUNCTION private.pos_quotation_document(p_quotation_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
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
  WHERE q.id = p_quotation_id
$$;
REVOKE ALL ON FUNCTION private.pos_quotation_document(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.get_pos_quotation_document(p_quotation_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NOT COALESCE(public.has_staff_role(ARRAY['admin','sales','finance']::public.staff_role[]),false) THEN
    RAISE EXCEPTION 'quotation document requires admin, sales, or finance role' USING ERRCODE='42501';
  END IF;
  RETURN private.pos_quotation_document(p_quotation_id);
END;
$$;

CREATE TABLE private.gtr_quotation_shares (
  quotation_id uuid PRIMARY KEY REFERENCES public.pos_quotations(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL,
  recipient uuid NOT NULL,
  document jsonb NOT NULL,
  shared_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
ALTER TABLE private.gtr_quotation_shares ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_quotation_shares FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX gtr_quotation_shares_recipient_idx
  ON private.gtr_quotation_shares(recipient,shared_at DESC) WHERE revoked_at IS NULL;

CREATE FUNCTION public.set_gtr_quotation_account_access(p_quotation_id uuid,p_share boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  quote public.pos_quotations%ROWTYPE;
  recipient_id uuid;
  payload jsonb;
BEGIN
  IF NOT COALESCE(public.has_staff_role(ARRAY['admin','sales']::public.staff_role[]),false) OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'quotation sharing requires admin or sales role' USING ERRCODE='42501';
  END IF;
  IF p_share IS NULL OR p_quotation_id IS NULL THEN RETURN false; END IF;
  SELECT q.* INTO quote FROM public.pos_quotations q WHERE q.id=p_quotation_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF p_share THEN
    IF quote.status NOT IN ('issued','sent')
       OR quote.valid_until < (now() AT TIME ZONE 'Africa/Harare')::date THEN RETURN false; END IF;
    SELECT u.id INTO recipient_id
    FROM public.customers c JOIN auth.users u ON u.id=c.profile_id
    WHERE c.id=quote.customer_id AND NOT coalesce(u.is_anonymous,false)
      AND (u.email_confirmed_at IS NOT NULL OR u.phone_confirmed_at IS NOT NULL);
    IF recipient_id IS NULL THEN RETURN false; END IF;
    payload:=private.pos_quotation_document(quote.id);
    IF coalesce(jsonb_array_length(payload->'lines'),0)=0 THEN RETURN false; END IF;
    INSERT INTO private.gtr_quotation_shares AS existing(quotation_id,customer_id,recipient,document)
    VALUES(quote.id,quote.customer_id,recipient_id,payload)
    ON CONFLICT(quotation_id) DO UPDATE SET customer_id=excluded.customer_id,
      recipient=excluded.recipient,document=excluded.document,shared_at=now(),revoked_at=NULL
    WHERE existing.revoked_at IS NOT NULL OR existing.customer_id<>excluded.customer_id
      OR existing.recipient<>excluded.recipient OR existing.document<>excluded.document;
  ELSE
    UPDATE private.gtr_quotation_shares SET revoked_at=now()
    WHERE quotation_id=quote.id AND revoked_at IS NULL;
  END IF;

  IF FOUND THEN
    PERFORM public._log_pos_action(
      CASE WHEN p_share THEN 'quotation_account_shared' ELSE 'quotation_account_revoked' END,
      'pos_quotations',quote.id,NULL,jsonb_build_object('account_access',p_share),NULL);
  END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION private.my_gtr_shared_quotations()
RETURNS TABLE(id uuid, shared_at timestamptz, document jsonb)
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT s.quotation_id,s.shared_at,s.document || jsonb_build_object('status',
    CASE WHEN q.status IN ('issued','sent') AND (s.document->>'validUntil')::date < (now() AT TIME ZONE 'Africa/Harare')::date
      THEN 'expired' ELSE q.status::text END)
  FROM private.gtr_quotation_shares s
    JOIN public.pos_quotations q ON q.id=s.quotation_id AND q.customer_id=s.customer_id
    JOIN public.customers c ON c.id=s.customer_id AND c.profile_id=s.recipient
  WHERE s.recipient=private.verified_gtr_customer() AND s.revoked_at IS NULL
    AND q.status NOT IN ('draft','cancelled')
$$;

CREATE FUNCTION public.list_my_gtr_shared_quotations()
RETURNS TABLE(id uuid, number text, currency text, total text, valid_until text, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT q.id,q.document->>'number',q.document->>'currency',q.document->>'total',
    q.document->>'validUntil',q.document->>'status'
  FROM private.my_gtr_shared_quotations() q ORDER BY q.shared_at DESC,q.id LIMIT 50
$$;

CREATE FUNCTION public.get_my_gtr_shared_quotation(p_quotation_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT q.document FROM private.my_gtr_shared_quotations() q WHERE q.id=p_quotation_id
$$;

REVOKE ALL ON FUNCTION private.my_gtr_shared_quotations() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.set_gtr_quotation_account_access(uuid,boolean),
  public.list_my_gtr_shared_quotations(),public.get_my_gtr_shared_quotation(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.set_gtr_quotation_account_access(uuid,boolean),
  public.list_my_gtr_shared_quotations(),public.get_my_gtr_shared_quotation(uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
