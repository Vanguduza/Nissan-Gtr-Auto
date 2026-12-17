-- Recover expired receipt claims with a monotonic attempt fence.
CREATE OR REPLACE FUNCTION public.claim_waha_receipt(p_session text,p_account_id text,p_generation bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE o public.customer_receipt_outbox%ROWTYPE; v_artifact public.receipt_pdf_artifacts%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('gtr-waha-receipt:'||p_account_id,0));
  IF NOT EXISTS(SELECT 1 FROM private.gtr_waha_account_binding b WHERE b.session=p_session AND b.account_id=p_account_id AND b.generation=p_generation AND b.enabled)
    OR EXISTS(SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=p_account_id)
  THEN RETURN NULL; END IF;

  -- The account lock is shared with admission and completion. Only a provably
  -- pre-admission lease can be recovered, and the next claim advances the attempt.
  WITH expired AS (
    SELECT r.outbox_id,
      CASE WHEN r.revoked_at IS NOT NULL THEN 'revoked'
           WHEN r.attempt >= 3 THEN 'held'
           ELSE 'queued' END AS recovered_state
    FROM private.gtr_waha_receipt_routes r
    JOIN public.customer_receipt_outbox x ON x.id = r.outbox_id AND x.attempt_count = r.attempt
    WHERE (r.session,r.account_id,r.generation) = (p_session,p_account_id,p_generation)
      AND r.state = 'claimed' AND r.admitted_at IS NULL AND r.provider_message_id IS NULL
      AND r.claim_at < now() - interval '2 minutes'
      AND x.whatsapp_transport = 'waha_gows' AND x.status = 'sending'
      AND x.delivery_disposition IS NULL
    FOR UPDATE OF x,r
  ), recovered AS (
    UPDATE private.gtr_waha_receipt_routes r
    SET state = expired.recovered_state, claim_at = NULL
    FROM expired WHERE r.outbox_id = expired.outbox_id
    RETURNING r.outbox_id,r.state
  )
  UPDATE public.customer_receipt_outbox x
  SET status = CASE WHEN recovered.state = 'queued' THEN 'pending'::public.receipt_outbox_status
                    ELSE 'failed'::public.receipt_outbox_status END,
      delivery_disposition = CASE WHEN recovered.state = 'queued' THEN NULL ELSE 'rejected' END,
      claimed_at = NULL, next_attempt_at = NULL,
      last_error = CASE WHEN recovered.state = 'queued' THEN NULL ELSE 'WAHA held before submission' END
  FROM recovered WHERE x.id = recovered.outbox_id;

  IF EXISTS(
    SELECT 1 FROM private.gtr_waha_receipt_routes r
    WHERE r.account_id=p_account_id AND r.state IN ('claimed','admitted','uncertain')
  ) THEN RETURN NULL; END IF;
  SELECT x.* INTO o FROM public.customer_receipt_outbox x
    JOIN private.gtr_waha_receipt_routes r ON r.outbox_id=x.id
    JOIN public.sales_invoices i ON i.id=x.document_id
    JOIN public.customers c ON c.id=i.customer_id
    JOIN auth.users u ON u.id=c.profile_id AND u.id=r.consented_by
    JOIN public.receipt_pdf_artifacts a ON a.id=x.receipt_pdf_artifact_id AND a.document_id=x.document_id AND a.pdf_storage_path=x.pdf_storage_path
  WHERE x.whatsapp_transport='waha_gows' AND x.channel='whatsapp' AND x.status='pending'
    AND r.state='queued' AND r.revoked_at IS NULL AND r.session=p_session AND r.account_id=p_account_id AND r.generation=p_generation AND r.recipient=x.recipient
    AND c.whatsapp_receipts AND u.phone_confirmed_at IS NOT NULL AND ltrim(u.phone,'+')=substring(x.recipient FROM 2)
    AND x.delivery_disposition IS NULL AND x.attempt_count < 3 AND i.status='posted' AND a.source_amount_paid IS NOT DISTINCT FROM i.amount_paid
    AND a.content_sha256 ~ '^[a-f0-9]{64}$' AND a.byte_size BETWEEN 5 AND 2097152
    AND a.pdf_storage_path=i.id::text||'/'||a.content_sha256||'.pdf'
  ORDER BY x.created_at,x.id LIMIT 1 FOR UPDATE OF x,r SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO v_artifact FROM public.receipt_pdf_artifacts WHERE id=o.receipt_pdf_artifact_id;
  UPDATE public.customer_receipt_outbox SET status='sending',attempt_count=attempt_count+1,claimed_at=now(),last_error=NULL WHERE id=o.id RETURNING * INTO o;
  UPDATE private.gtr_waha_receipt_routes SET state='claimed',attempt=o.attempt_count,claim_at=now(),artifact_sha256=v_artifact.content_sha256,artifact_path=v_artifact.pdf_storage_path,artifact_bytes=v_artifact.byte_size WHERE outbox_id=o.id;
  RETURN jsonb_build_object('id',o.id,'attempt',o.attempt_count,'provider','waha_gows','session',p_session,'accountId',p_account_id,'generation',p_generation,'recipient',o.recipient,'artifactSha256',v_artifact.content_sha256,'storagePath',v_artifact.pdf_storage_path,'byteSize',v_artifact.byte_size,'caption','GTR Auto receipt');
END $$;
