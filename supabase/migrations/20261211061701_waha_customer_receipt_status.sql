-- Customer-owned status lookup, without granting access to the staff outbox or private inbox.
-- Exposes no provider identifiers, credentials, document URLs, or full phone number.
CREATE FUNCTION public.get_my_waha_receipt(p_invoice_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); o public.customer_receipt_outbox%ROWTYPE;
  r private.gtr_waha_receipt_routes%ROWTYPE; v_ack text; v_state text; v_available boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR actor IS NULL OR COALESCE(auth.jwt()->>'is_anonymous','false')='true' THEN RETURN NULL; END IF;
  SELECT x.* INTO o FROM public.customer_receipt_outbox x
  JOIN public.sales_invoices i ON i.id=x.document_id
  JOIN public.customers c ON c.id=i.customer_id
  WHERE i.id=p_invoice_id AND i.status='posted' AND c.profile_id=actor AND x.channel='whatsapp';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO r FROM private.gtr_waha_receipt_routes WHERE outbox_id=o.id AND consented_by=actor;
  IF FOUND THEN
    SELECT acknowledgement INTO v_ack FROM private.gtr_waha_receipt_delivery WHERE outbox_id=o.id;
    v_state:=CASE WHEN r.state='submitted' THEN COALESCE(v_ack,'submitted')
      WHEN r.state='uncertain' THEN 'uncertain' WHEN r.state='admitted' THEN 'processing'
      WHEN r.state='revoked' OR r.revoked_at IS NOT NULL THEN 'cancelled'
      WHEN r.state='held'
        OR NOT EXISTS(SELECT 1 FROM private.gtr_waha_account_binding b
          WHERE b.session=r.session AND b.account_id=r.account_id AND b.generation=r.generation AND b.enabled)
        OR EXISTS(SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=r.account_id) THEN 'held'
      WHEN r.state IN ('claimed','admitted') THEN 'processing' ELSE 'queued' END;
    RETURN jsonb_build_object('state',v_state,'requestId',o.id,'phoneSuffix',right(r.recipient,4),
      'canRequest',false,'canCancel',r.state IN ('queued','claimed','held') AND r.revoked_at IS NULL);
  END IF;
  IF o.whatsapp_transport IS NOT NULL OR o.status<>'pending' OR o.attempt_count<>0 THEN RETURN NULL; END IF;
  SELECT EXISTS(SELECT 1 FROM public.sales_invoices i JOIN public.customers c ON c.id=i.customer_id JOIN auth.users u ON u.id=c.profile_id
    WHERE i.id=p_invoice_id AND c.profile_id=actor AND c.whatsapp_receipts AND u.phone_confirmed_at IS NOT NULL
    AND o.recipient ~ '^\+[1-9][0-9]{7,14}$' AND ltrim(u.phone,'+')=substring(o.recipient FROM 2))
    AND (SELECT count(*) FROM private.gtr_waha_account_binding b WHERE b.enabled)=1
    AND EXISTS(SELECT 1 FROM private.gtr_waha_account_binding b WHERE b.enabled AND NOT EXISTS(SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=b.account_id))
    INTO v_available;
  IF NOT v_available THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('state','available','requestId',o.id,'phoneSuffix',right(o.recipient,4),'canRequest',true,'canCancel',false);
END $$;
REVOKE ALL ON FUNCTION public.get_my_waha_receipt(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.get_my_waha_receipt(uuid) TO authenticated;
