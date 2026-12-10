-- Transactional wake-up hints. The durable outboxes remain authoritative.
CREATE OR REPLACE FUNCTION private.notify_gtr_outbox_ready() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF TG_TABLE_NAME='sms_outbox' THEN
    PERFORM pg_catalog.pg_notify('gtr_sms_outbox_ready','');
  ELSE
    PERFORM pg_catalog.pg_notify('gtr_receipt_outbox_ready','');
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.notify_gtr_outbox_ready() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER gtr_sms_outbox_wake AFTER INSERT ON public.sms_outbox
FOR EACH ROW EXECUTE FUNCTION private.notify_gtr_outbox_ready();
CREATE TRIGGER gtr_receipt_outbox_wake AFTER INSERT ON public.customer_receipt_outbox
FOR EACH ROW EXECUTE FUNCTION private.notify_gtr_outbox_ready();

-- Receipts exist independently of the customer's choice to receive messages.
-- Render posted invoices and credit notes even when no channel was selected.
CREATE OR REPLACE FUNCTION private.notify_gtr_posted_receipt() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF NEW.status='posted' THEN
    IF TG_OP='INSERT' THEN
      PERFORM pg_catalog.pg_notify('gtr_receipt_outbox_ready','');
    ELSIF OLD.status IS DISTINCT FROM NEW.status OR OLD.amount_paid IS DISTINCT FROM NEW.amount_paid THEN
      PERFORM pg_catalog.pg_notify('gtr_receipt_outbox_ready','');
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.notify_gtr_posted_receipt() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER gtr_posted_receipt_wake AFTER INSERT OR UPDATE OF status,amount_paid ON public.sales_invoices
FOR EACH ROW EXECUTE FUNCTION private.notify_gtr_posted_receipt();

ALTER TABLE public.receipt_pdf_artifacts ADD COLUMN source_amount_paid numeric;

CREATE OR REPLACE FUNCTION public.list_receipt_documents_needing_pdf(p_limit integer DEFAULT 20)
RETURNS TABLE(document_id uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;
  RETURN QUERY
  SELECT i.id FROM public.sales_invoices i
  WHERE i.status='posted' AND i.doc_type IN ('invoice','credit_note')
    AND (NOT EXISTS (SELECT 1 FROM public.receipt_pdf_artifacts a WHERE a.document_id=i.id AND a.source_amount_paid IS NOT DISTINCT FROM i.amount_paid)
      OR EXISTS (SELECT 1 FROM public.customer_receipt_outbox o WHERE o.document_id=i.id
        AND o.status IN ('pending','rendering','failed') AND o.attempt_count<8
        AND (o.delivery_disposition IS NULL OR o.delivery_disposition='rejected')
        AND (o.download_url IS NULL OR EXISTS (SELECT 1 FROM public.receipt_pdf_artifacts a WHERE a.document_id=i.id AND (a.signed_url_expires_at IS NULL OR a.signed_url_expires_at<=now())))))
  ORDER BY i.posted_at NULLS LAST,i.id
  LIMIT LEAST(100,GREATEST(1,COALESCE(p_limit,20)));
END $$;
REVOKE ALL ON FUNCTION public.list_receipt_documents_needing_pdf(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.list_receipt_documents_needing_pdf(integer) TO service_role;

-- Keep an exact attempt and provider submission receipt. Unknown outcomes are
-- quarantined, not retried as failures. Existing sent history is not rewritten.
ALTER TABLE public.customer_receipt_outbox ADD COLUMN delivery_disposition text,
  ADD COLUMN provider_message_id text, ADD COLUMN next_attempt_at timestamptz;
ALTER TABLE public.customer_receipt_outbox ADD CONSTRAINT receipt_delivery_disposition_check
  CHECK (delivery_disposition IS NULL OR delivery_disposition IN ('submitted','rejected','uncertain'));
-- Previous attempted deliveries have no trustworthy provider receipt.
UPDATE public.customer_receipt_outbox SET delivery_disposition='uncertain',status='failed',claimed_at=NULL,
  last_error='Legacy delivery attempt requires reconciliation before retry'
WHERE status IN ('sending','failed') AND attempt_count>0;
CREATE OR REPLACE FUNCTION public.claim_receipt_outbox_batch_v2(p_limit integer,p_sms boolean,p_email boolean,p_whatsapp boolean)
RETURNS SETOF public.customer_receipt_outbox LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;
  UPDATE public.customer_receipt_outbox SET status='failed',delivery_disposition='uncertain',
    last_error='Delivery outcome unknown after worker interruption; reconcile before retry',claimed_at=NULL
  WHERE status='sending' AND COALESCE(claimed_at,created_at)<now()-interval '15 minutes';
  RETURN QUERY WITH picked AS (
    SELECT o.id FROM public.customer_receipt_outbox o WHERE o.status IN ('pending','failed')
      AND (o.delivery_disposition IS NULL OR o.delivery_disposition='rejected')
      AND o.download_url IS NOT NULL AND o.pdf_storage_path IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.receipt_pdf_artifacts a JOIN public.sales_invoices i ON i.id=a.document_id
        WHERE a.id=o.receipt_pdf_artifact_id AND a.document_id=o.document_id AND a.pdf_storage_path=o.pdf_storage_path
          AND a.source_amount_paid IS NOT DISTINCT FROM i.amount_paid AND a.signed_url_expires_at>now())
      AND o.attempt_count<8 AND (o.next_attempt_at IS NULL OR o.next_attempt_at<=now())
      AND ((o.channel='sms' AND p_sms) OR (o.channel='email' AND p_email) OR (o.channel='whatsapp' AND p_whatsapp))
    ORDER BY o.created_at,o.id LIMIT LEAST(100,GREATEST(1,COALESCE(p_limit,1))) FOR UPDATE OF o SKIP LOCKED
  ) UPDATE public.customer_receipt_outbox o SET status='sending',attempt_count=o.attempt_count+1,
      claimed_at=now(),last_error=NULL,delivery_disposition=NULL,provider_message_id=NULL
    FROM picked WHERE o.id=picked.id RETURNING o.*;
END $$;
REVOKE ALL ON FUNCTION public.claim_receipt_outbox_batch_v2(integer,boolean,boolean,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_receipt_outbox_batch_v2(integer,boolean,boolean,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.finish_receipt_outbox_attempt(p_id uuid,p_attempt integer,p_disposition text,p_provider_message_id text,p_error text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE affected integer;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;
  IF p_disposition IS NULL OR p_disposition NOT IN ('submitted','rejected','uncertain') THEN RAISE EXCEPTION 'invalid receipt disposition'; END IF;
  IF p_disposition='submitted' AND (NULLIF(trim(p_provider_message_id),'') IS NULL OR length(p_provider_message_id)>512) THEN RAISE EXCEPTION 'provider submission receipt required'; END IF;
  IF p_disposition<>'submitted' AND p_provider_message_id IS NOT NULL THEN RAISE EXCEPTION 'provider receipt only permitted for submission'; END IF;
  UPDATE public.customer_receipt_outbox SET
    status=CASE WHEN p_disposition='submitted' THEN 'sent'::public.receipt_outbox_status ELSE 'failed'::public.receipt_outbox_status END,
    delivery_disposition=p_disposition,provider_message_id=p_provider_message_id,claimed_at=NULL,
    sent_at=CASE WHEN p_disposition='submitted' THEN now() ELSE NULL END,
    last_error=CASE WHEN p_disposition='submitted' THEN NULL ELSE left(COALESCE(p_error,'Delivery not confirmed'),2000) END,
    next_attempt_at=CASE WHEN p_disposition='rejected' THEN now()+interval '5 minutes' ELSE NULL END
  WHERE id=p_id AND status='sending' AND attempt_count=p_attempt;
  GET DIAGNOSTICS affected=ROW_COUNT;
  IF affected=1 THEN RETURN true; END IF;
  RETURN EXISTS (SELECT 1 FROM public.customer_receipt_outbox WHERE id=p_id AND attempt_count=p_attempt
    AND delivery_disposition=p_disposition AND provider_message_id IS NOT DISTINCT FROM p_provider_message_id);
END $$;
REVOKE ALL ON FUNCTION public.finish_receipt_outbox_attempt(uuid,integer,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finish_receipt_outbox_attempt(uuid,integer,text,text,text) TO service_role;

-- Release only the active single-tender order on a verified terminal failure.
-- Split payments have separate captured-funds/refund workflows; never release
-- their stock automatically while the split remains unresolved.
CREATE OR REPLACE FUNCTION private.release_failed_paynow_reservation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE o public.commerce_orders%ROWTYPE;
BEGIN
  IF NEW.status<>'failed' OR OLD.status IS NOT DISTINCT FROM NEW.status OR NEW.commerce_order_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO o FROM public.commerce_orders WHERE id=NEW.commerce_order_id FOR UPDATE;
  IF NOT FOUND OR o.active_payment_provider IS DISTINCT FROM 'paynow' OR o.active_payment_intent_id IS DISTINCT FROM NEW.id
    OR o.finalized_at IS NOT NULL OR o.settled_payment_entry_id IS NOT NULL
    OR o.state NOT IN ('awaiting_payment','payment_processing','payment_failed') THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.pos_split_payment_sessions s WHERE s.commerce_order_id=o.id AND s.status NOT IN ('settled','cancelled')) THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.paynow_payment_intents i WHERE i.commerce_order_id=o.id AND i.id<>NEW.id AND i.status='pending') THEN RETURN NEW; END IF;
  PERFORM private.release_commerce_order(o.id,'payment_failed',NEW.failure_reason);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.release_failed_paynow_reservation() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER gtr_release_failed_paynow_reservation AFTER UPDATE OF status ON public.paynow_payment_intents
FOR EACH ROW EXECUTE FUNCTION private.release_failed_paynow_reservation();

-- Expiry must not silently cancel an unresolved split tender, particularly a
-- captured leg whose amount must be returned via the explicit refund workflow.
CREATE OR REPLACE FUNCTION private.expire_commerce_checkouts_internal() RETURNS integer
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r record; v_count integer:=0;
BEGIN
  FOR r IN SELECT o.id FROM public.commerce_orders o
    WHERE o.state IN ('awaiting_payment','payment_processing','payment_failed')
      AND o.reservation_expires_at<=now() AND o.settled_payment_entry_id IS NULL AND o.finalized_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.pos_split_payment_sessions s WHERE s.commerce_order_id=o.id AND s.status NOT IN ('settled','cancelled'))
    FOR UPDATE OF o SKIP LOCKED
  LOOP
    PERFORM private.release_commerce_order(r.id,'payment_expired','reservation TTL expired');
    v_count:=v_count+1;
  END LOOP;
  RETURN v_count;
END $$;

-- Keep polling cadence aligned with the five-minute recovery timer.
ALTER TABLE public.paynow_provider_sessions ALTER COLUMN next_check_at SET DEFAULT now()+interval '5 minutes';

-- Validate the rendered balance at registration; keep already issued links
-- stable when subsequent partial payments refresh a receipt's contents.
CREATE OR REPLACE FUNCTION public.mark_receipt_pdf_ready_v2(p_document_id uuid,p_storage_path text,p_amount_paid numeric,p_byte_size integer,p_content_sha256 text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE inv public.sales_invoices%ROWTYPE; token text; art uuid; url text; summary text; tender_names text; branch_code text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;
  SELECT * INTO inv FROM public.sales_invoices WHERE id=p_document_id FOR UPDATE;
  IF NOT FOUND OR inv.status<>'posted' OR inv.amount_paid IS DISTINCT FROM p_amount_paid THEN RAISE EXCEPTION 'Receipt balance changed during rendering'; END IF;
  IF p_content_sha256 IS NULL OR p_content_sha256 !~ '^[a-f0-9]{64}$' OR p_byte_size IS NULL OR p_byte_size<=0
    OR p_storage_path IS DISTINCT FROM p_document_id::text||'/'||p_content_sha256||'.pdf' THEN RAISE EXCEPTION 'Invalid receipt content identity'; END IF;
  SELECT download_token INTO token FROM public.receipt_pdf_artifacts WHERE document_id=p_document_id;
  art:=public.mark_receipt_pdf_ready(p_document_id,p_storage_path,token,now()+interval '7 days',p_byte_size,p_content_sha256);
  UPDATE public.receipt_pdf_artifacts SET source_amount_paid=p_amount_paid WHERE id=art RETURNING download_url INTO url;
  SELECT w.code INTO branch_code FROM public.warehouses w WHERE w.id=inv.warehouse_id;
  SELECT string_agg(DISTINCT pe.tender::text,', ' ORDER BY pe.tender::text) INTO tender_names
    FROM public.payment_allocations pa JOIN public.payment_entries pe ON pe.id=pa.payment_entry_id
    WHERE pa.sales_invoice_id=inv.id AND pe.status='posted';
  summary:=format('GTR Auto%s %s %s %s. Total %s %s. Paid %s %s. %s.',
    CASE WHEN branch_code IS NULL THEN '' ELSE ' '||branch_code END,
    CASE WHEN inv.doc_type='credit_note' THEN 'Credit' ELSE 'Sale' END,
    COALESCE(inv.document_number,inv.id::text),COALESCE(to_char(inv.posted_at AT TIME ZONE 'Africa/Harare','YYYY-MM-DD HH24:MI'),''),
    inv.currency,inv.total,inv.currency,inv.amount_paid,COALESCE(tender_names,'No posted tender'));
  UPDATE public.customer_receipt_outbox o SET summary_body=summary||CASE WHEN o.channel IN ('sms','whatsapp') THEN E'\n'||url ELSE '' END
    WHERE o.document_id=p_document_id AND o.status IN ('pending','rendering','failed');
  RETURN art;
END $$;
REVOKE ALL ON FUNCTION public.mark_receipt_pdf_ready_v2(uuid,text,numeric,integer,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.mark_receipt_pdf_ready_v2(uuid,text,numeric,integer,text) TO service_role;
