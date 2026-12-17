-- Minimal exact owner-only case projection; never disclose internal notes,
-- stock identifiers, refund instructions, or approval authority.
CREATE FUNCTION public.get_gtr_customer_case_status(p_case_id uuid,p_case_kind text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=private.verified_gtr_customer(); result jsonb;
BEGIN
 IF actor IS NULL OR p_case_id IS NULL THEN RETURN NULL; END IF;
 IF p_case_kind='return' THEN
  SELECT jsonb_build_object('id',r.id,'kind','return','status',r.status,'updated_at',r.updated_at)
  INTO result FROM public.customer_return_requests r
  JOIN public.customers c ON c.id=r.customer_id AND c.profile_id=actor
  JOIN public.sales_invoices i ON i.id=r.source_invoice_id AND i.customer_id=c.id
  WHERE r.id=p_case_id;
 ELSIF p_case_kind='warranty' THEN
  -- Require an explicitly attributed claim AND its same-owner invoice.
  -- Serial-only or unattributed claims must be resolved by staff.
  SELECT jsonb_build_object('id',w.id,'kind','warranty','status',w.status,'updated_at',w.updated_at)
  INTO result FROM public.warranty_claims w
  JOIN public.customers c ON c.id=w.customer_id AND c.profile_id=actor
  JOIN public.sales_invoices i ON i.id=w.sales_invoice_id AND i.customer_id=c.id
  WHERE w.id=p_case_id;
 END IF;
 RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.get_gtr_customer_case_status(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_gtr_customer_case_status(uuid,text) TO authenticated;
NOTIFY pgrst,'reload schema';
