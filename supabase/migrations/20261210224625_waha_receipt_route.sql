-- Explicit customer-requested receipt route. No active account or transport is seeded.
ALTER TABLE public.customer_receipt_outbox ADD COLUMN whatsapp_transport text;
ALTER TABLE public.customer_receipt_outbox ADD CONSTRAINT gtr_receipt_whatsapp_transport_check
  CHECK (whatsapp_transport IS NULL OR (channel='whatsapp' AND whatsapp_transport='waha_gows'));

CREATE TABLE private.gtr_waha_receipt_routes (
  outbox_id uuid PRIMARY KEY REFERENCES public.customer_receipt_outbox(id) ON DELETE RESTRICT,
  session text NOT NULL,
  account_id text NOT NULL,
  generation bigint NOT NULL,
  consented_by uuid NOT NULL,
  recipient text NOT NULL CHECK(recipient ~ '^\+[1-9][0-9]{7,14}$'),
  consent_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','claimed','admitted','held','submitted','uncertain','revoked')),
  attempt integer,
  claim_at timestamptz,
  admitted_at timestamptz,
  artifact_sha256 text,
  artifact_path text,
  artifact_bytes integer,
  provider_message_id text,
  FOREIGN KEY(session,account_id,generation) REFERENCES private.gtr_waha_account_binding(session,account_id,generation),
  CHECK((state='submitted')=(provider_message_id IS NOT NULL)),
  CHECK(provider_message_id IS NULL OR length(provider_message_id) BETWEEN 1 AND 512)
);
-- At most one unresolved attempt per exact account, even across generations.
-- An uncertain attempt is never automatically reclaimed or repeated.
CREATE UNIQUE INDEX gtr_waha_one_unresolved_receipt ON private.gtr_waha_receipt_routes(account_id)
  WHERE state IN ('claimed','admitted','uncertain');
CREATE UNIQUE INDEX gtr_waha_unique_provider_receipt ON private.gtr_waha_receipt_routes(session,account_id,generation,provider_message_id)
  WHERE provider_message_id IS NOT NULL;
ALTER TABLE private.gtr_waha_receipt_routes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_waha_receipt_routes FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.gtr_waha_transport_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF OLD.whatsapp_transport IS NOT NULL AND OLD.whatsapp_transport IS DISTINCT FROM NEW.whatsapp_transport
  THEN RAISE EXCEPTION 'Receipt transport is immutable'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.gtr_waha_transport_immutable() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER gtr_waha_transport_immutable BEFORE UPDATE OF whatsapp_transport ON public.customer_receipt_outbox
FOR EACH ROW EXECUTE FUNCTION private.gtr_waha_transport_immutable();

-- Customer-facing RPC checks invoice ownership, confirmed number and affirmative request.
-- The customer does not choose a different account or recipient. Only one active,
-- non-held account is allowed for this rollout; otherwise no route is selected.
CREATE OR REPLACE FUNCTION public.request_waha_receipt(p_outbox_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE o public.customer_receipt_outbox%ROWTYPE; b private.gtr_waha_account_binding%ROWTYPE; actor uuid:=auth.uid();
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR actor IS NULL OR COALESCE(auth.jwt()->>'is_anonymous','false')='true' THEN RETURN false; END IF;
  SELECT * INTO o FROM public.customer_receipt_outbox WHERE id=p_outbox_id FOR UPDATE;
  IF NOT FOUND OR o.channel<>'whatsapp' OR o.status<>'pending' OR o.attempt_count<>0 OR o.whatsapp_transport IS NOT NULL THEN RETURN false; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.sales_invoices i JOIN public.customers c ON c.id=i.customer_id JOIN auth.users u ON u.id=c.profile_id
    WHERE i.id=o.document_id AND i.status='posted' AND u.id=actor AND c.whatsapp_receipts
      AND u.phone_confirmed_at IS NOT NULL AND o.recipient ~ '^\+[1-9][0-9]{7,14}$' AND ltrim(u.phone,'+')=substring(o.recipient FROM 2)) THEN RETURN false; END IF;
  IF (SELECT count(*) FROM private.gtr_waha_account_binding x WHERE x.enabled)<>1 THEN RETURN false; END IF;
  SELECT x.* INTO b FROM private.gtr_waha_account_binding x WHERE x.enabled
    AND NOT EXISTS(SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=x.account_id);
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO private.gtr_waha_receipt_routes(outbox_id,session,account_id,generation,consented_by,recipient)
    VALUES(o.id,b.session,b.account_id,b.generation,actor,o.recipient);
  UPDATE public.customer_receipt_outbox SET whatsapp_transport='waha_gows' WHERE id=o.id;
  PERFORM pg_notify('gtr_receipt_outbox_ready','');
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.request_waha_receipt(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.request_waha_receipt(uuid) TO authenticated;

CREATE FUNCTION public.revoke_waha_receipt(p_outbox_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE affected integer;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR auth.uid() IS NULL THEN RETURN false; END IF;
  UPDATE private.gtr_waha_receipt_routes SET revoked_at=COALESCE(revoked_at,now()),state=CASE WHEN state IN ('queued','held') THEN 'revoked' ELSE state END
  WHERE outbox_id=p_outbox_id AND consented_by=auth.uid();
  GET DIAGNOSTICS affected=ROW_COUNT;
  RETURN affected=1;
END $$;
REVOKE ALL ON FUNCTION public.revoke_waha_receipt(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.revoke_waha_receipt(uuid) TO authenticated;

-- Claims and admission serialize per account; no automatic expiry/retry of an
-- uncertain attempt. A stopped worker must be fenced before manual recovery.
CREATE OR REPLACE FUNCTION public.claim_waha_receipt(p_session text,p_account_id text,p_generation bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE o public.customer_receipt_outbox%ROWTYPE; v_artifact public.receipt_pdf_artifacts%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('gtr-waha-receipt:'||p_account_id,0));
  IF NOT EXISTS(SELECT 1 FROM private.gtr_waha_account_binding b WHERE b.session=p_session AND b.account_id=p_account_id AND b.generation=p_generation AND b.enabled)
    OR EXISTS(SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=p_account_id)
    OR EXISTS(SELECT 1 FROM private.gtr_waha_receipt_routes r WHERE r.account_id=p_account_id AND r.state IN ('claimed','admitted','uncertain')) THEN RETURN NULL; END IF;
  SELECT x.* INTO o FROM public.customer_receipt_outbox x
    JOIN private.gtr_waha_receipt_routes r ON r.outbox_id=x.id
    JOIN public.sales_invoices i ON i.id=x.document_id
    JOIN public.customers c ON c.id=i.customer_id
    JOIN auth.users u ON u.id=c.profile_id AND u.id=r.consented_by
    JOIN public.receipt_pdf_artifacts a ON a.id=x.receipt_pdf_artifact_id AND a.document_id=x.document_id AND a.pdf_storage_path=x.pdf_storage_path
  WHERE x.whatsapp_transport='waha_gows' AND x.channel='whatsapp' AND x.status='pending'
    AND r.state='queued' AND r.revoked_at IS NULL AND r.session=p_session AND r.account_id=p_account_id AND r.generation=p_generation AND r.recipient=x.recipient
    AND c.whatsapp_receipts AND u.phone_confirmed_at IS NOT NULL AND ltrim(u.phone,'+')=substring(x.recipient FROM 2)
    AND x.delivery_disposition IS NULL AND x.attempt_count=0 AND i.status='posted' AND a.source_amount_paid IS NOT DISTINCT FROM i.amount_paid
    AND a.content_sha256 ~ '^[a-f0-9]{64}$' AND a.byte_size BETWEEN 5 AND 2097152
    AND a.pdf_storage_path=i.id::text||'/'||a.content_sha256||'.pdf'
  ORDER BY x.created_at,x.id LIMIT 1 FOR UPDATE OF x,r SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO v_artifact FROM public.receipt_pdf_artifacts WHERE id=o.receipt_pdf_artifact_id;
  UPDATE public.customer_receipt_outbox SET status='sending',attempt_count=attempt_count+1,claimed_at=now(),last_error=NULL WHERE id=o.id RETURNING * INTO o;
  UPDATE private.gtr_waha_receipt_routes SET state='claimed',attempt=o.attempt_count,claim_at=now(),artifact_sha256=v_artifact.content_sha256,artifact_path=v_artifact.pdf_storage_path,artifact_bytes=v_artifact.byte_size WHERE outbox_id=o.id;
  RETURN jsonb_build_object('id',o.id,'attempt',o.attempt_count,'provider','waha_gows','session',p_session,'accountId',p_account_id,'generation',p_generation,'recipient',o.recipient,'artifactSha256',v_artifact.content_sha256,'storagePath',v_artifact.pdf_storage_path,'byteSize',v_artifact.byte_size,'caption','GTR Auto receipt');
END $$;
REVOKE ALL ON FUNCTION public.claim_waha_receipt(text,text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_waha_receipt(text,text,bigint) TO service_role;

CREATE FUNCTION public.admit_waha_receipt(p_id uuid,p_attempt integer,p_session text,p_account_id text,p_generation bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE o public.customer_receipt_outbox%ROWTYPE; r private.gtr_waha_receipt_routes%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('gtr-waha-receipt:'||p_account_id,0));
  SELECT * INTO o FROM public.customer_receipt_outbox WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR o.whatsapp_transport IS DISTINCT FROM 'waha_gows' OR o.status<>'sending' OR o.attempt_count IS DISTINCT FROM p_attempt THEN RETURN false; END IF;
  SELECT * INTO r FROM private.gtr_waha_receipt_routes WHERE outbox_id=p_id FOR UPDATE;
  IF NOT FOUND OR r.state<>'claimed' OR r.attempt IS DISTINCT FROM p_attempt OR r.session IS DISTINCT FROM p_session OR r.account_id IS DISTINCT FROM p_account_id OR r.generation IS DISTINCT FROM p_generation OR r.revoked_at IS NOT NULL OR r.recipient IS DISTINCT FROM o.recipient OR r.claim_at<now()-interval '2 minutes' THEN RETURN false; END IF;
  IF NOT EXISTS(SELECT 1 FROM private.gtr_waha_account_binding b WHERE b.session=p_session AND b.account_id=p_account_id AND b.generation=p_generation AND b.enabled)
    OR EXISTS(SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=p_account_id) THEN RETURN false; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.sales_invoices i JOIN public.customers c ON c.id=i.customer_id JOIN auth.users u ON u.id=c.profile_id
    JOIN public.receipt_pdf_artifacts a ON a.document_id=i.id AND a.id=o.receipt_pdf_artifact_id
    WHERE i.id=o.document_id AND i.status='posted' AND u.id=r.consented_by AND c.whatsapp_receipts AND u.phone_confirmed_at IS NOT NULL AND ltrim(u.phone,'+')=substring(o.recipient FROM 2)
    AND a.source_amount_paid IS NOT DISTINCT FROM i.amount_paid AND a.pdf_storage_path=r.artifact_path AND a.pdf_storage_path=o.pdf_storage_path AND a.content_sha256=r.artifact_sha256 AND a.byte_size=r.artifact_bytes) THEN RETURN false; END IF;
  UPDATE private.gtr_waha_receipt_routes SET state='admitted',admitted_at=now() WHERE outbox_id=p_id;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.admit_waha_receipt(uuid,integer,text,text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admit_waha_receipt(uuid,integer,text,text,bigint) TO service_role;

CREATE FUNCTION public.finish_waha_receipt(p_id uuid,p_attempt integer,p_session text,p_account_id text,p_generation bigint,p_disposition text,p_provider_message_id text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE o public.customer_receipt_outbox%ROWTYPE; r private.gtr_waha_receipt_routes%ROWTYPE; target text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;
  IF p_disposition IS NULL OR p_disposition NOT IN ('submitted','uncertain','hold') THEN RAISE EXCEPTION 'Invalid disposition'; END IF;
  IF p_disposition='submitted' AND (NULLIF(trim(p_provider_message_id),'') IS NULL OR length(p_provider_message_id)>512) THEN RAISE EXCEPTION 'Provider receipt required'; END IF;
  IF p_disposition<>'submitted' AND p_provider_message_id IS NOT NULL THEN RAISE EXCEPTION 'Unexpected provider receipt'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('gtr-waha-receipt:'||p_account_id,0));
  SELECT * INTO o FROM public.customer_receipt_outbox WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR o.whatsapp_transport IS DISTINCT FROM 'waha_gows' OR o.attempt_count IS DISTINCT FROM p_attempt THEN RETURN false; END IF;
  SELECT * INTO r FROM private.gtr_waha_receipt_routes WHERE outbox_id=p_id FOR UPDATE;
  IF NOT FOUND OR r.attempt IS DISTINCT FROM p_attempt OR r.session IS DISTINCT FROM p_session OR r.account_id IS DISTINCT FROM p_account_id OR r.generation IS DISTINCT FROM p_generation THEN RETURN false; END IF;
  IF r.state='submitted' AND p_disposition='submitted' THEN RETURN r.provider_message_id IS NOT DISTINCT FROM p_provider_message_id; END IF;
  IF r.state IN ('held','revoked') AND p_disposition='hold' THEN RETURN true; END IF;
  IF r.state='uncertain' AND p_disposition IN ('uncertain','hold') THEN RETURN true; END IF;
  IF r.state NOT IN ('claimed','admitted') OR o.status<>'sending' THEN RETURN false; END IF;
  IF p_disposition='submitted' AND r.state<>'admitted' THEN RETURN false; END IF;
  target:=CASE WHEN p_disposition='hold' AND r.state='claimed' THEN CASE WHEN r.revoked_at IS NULL THEN 'held' ELSE 'revoked' END WHEN p_disposition='submitted' THEN 'submitted' ELSE 'uncertain' END;
  UPDATE public.customer_receipt_outbox SET status=CASE WHEN target='submitted' THEN 'sent'::public.receipt_outbox_status ELSE 'failed'::public.receipt_outbox_status END,
    delivery_disposition=CASE WHEN target='submitted' THEN 'submitted' WHEN target='uncertain' THEN 'uncertain' ELSE 'rejected' END,
    provider_message_id=p_provider_message_id,claimed_at=NULL,next_attempt_at=NULL,
    sent_at=CASE WHEN target='submitted' THEN now() ELSE NULL END,
    last_error=CASE WHEN target='submitted' THEN NULL WHEN target='uncertain' THEN 'WAHA outcome requires reconciliation' ELSE 'WAHA held before submission' END
    WHERE id=p_id;
  UPDATE private.gtr_waha_receipt_routes SET state=target,provider_message_id=p_provider_message_id WHERE outbox_id=p_id;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.finish_waha_receipt(uuid,integer,text,text,bigint,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finish_waha_receipt(uuid,integer,text,text,bigint,text,text) TO service_role;

-- Provider acknowledgement correlation is exact and does not expose the inbox.
CREATE VIEW private.gtr_waha_receipt_delivery WITH (security_invoker=true) AS
SELECT r.outbox_id,r.session,r.account_id,r.generation,r.state,r.provider_message_id,
  CASE a.stage WHEN 1 THEN 'provider_accepted' WHEN 2 THEN 'delivered' WHEN 3 THEN 'read' END AS acknowledgement
FROM private.gtr_waha_receipt_routes r LEFT JOIN private.gtr_waha_ack_state a ON
  a.session=r.session AND a.account_id=r.account_id AND a.generation=r.generation AND a.provider_message_id=r.provider_message_id;
REVOKE ALL ON private.gtr_waha_receipt_delivery FROM PUBLIC,anon,authenticated,service_role;

-- Existing consumers, including the old local fixture stub, must never claim
-- a WAHA-pinned row. Preserve the original function grants and all other logic.

CREATE OR REPLACE FUNCTION public.claim_receipt_outbox_batch(p_limit integer DEFAULT 50) RETURNS SETOF public.customer_receipt_outbox
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_limit INT := LEAST(100, GREATEST(1, COALESCE(p_limit, 50)));
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required';
  END IF;

  -- Reclaim workers that died mid-send (default 15 minutes).
  UPDATE public.customer_receipt_outbox
  SET
    status = 'failed',
    last_error = left(
      COALESCE(last_error || '; ', '') || 'reclaimed: stuck in sending',
      2000
    ),
    claimed_at = NULL
  WHERE whatsapp_transport IS NULL AND status = 'sending'
    AND COALESCE(claimed_at, created_at) < now() - interval '15 minutes';

  RETURN QUERY
  WITH picked AS (
    SELECT o.id
    FROM public.customer_receipt_outbox o
    WHERE o.whatsapp_transport IS NULL AND o.status IN ('pending', 'failed')
      AND o.download_url IS NOT NULL
      AND o.attempt_count < 8
    ORDER BY o.created_at
    LIMIT v_limit
    FOR UPDATE OF o SKIP LOCKED
  )
  UPDATE public.customer_receipt_outbox o
  SET
    status = 'sending',
    attempt_count = o.attempt_count + 1,
    last_error = NULL,
    claimed_at = now()
  FROM picked
  WHERE o.id = picked.id
  RETURNING o.*;
END;
$$;

CREATE OR REPLACE FUNCTION public.process_receipt_outbox_batch(p_limit integer DEFAULT 50, p_stub_success boolean DEFAULT true) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_row public.customer_receipt_outbox%ROWTYPE;
  v_count INT := 0;
  v_limit INT := LEAST(100, GREATEST(1, COALESCE(p_limit, 50)));
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required';
  END IF;

  FOR v_row IN
    SELECT *
    FROM public.customer_receipt_outbox
    WHERE whatsapp_transport IS NULL AND status IN ('pending', 'failed')
      AND download_url IS NOT NULL
      AND attempt_count < 8
    ORDER BY created_at
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  LOOP
    IF v_row.status = 'sent' THEN
      CONTINUE;
    END IF;

    IF p_stub_success THEN
      UPDATE public.customer_receipt_outbox
      SET
        status = 'sent',
        attempt_count = attempt_count + 1,
        last_error = NULL,
        sent_at = now(),
        claimed_at = NULL
      WHERE id = v_row.id
        AND status IS DISTINCT FROM 'sent';
    ELSE
      UPDATE public.customer_receipt_outbox
      SET
        status = 'failed',
        attempt_count = attempt_count + 1,
        last_error = COALESCE(last_error, 'stub send failed'),
        claimed_at = NULL
      WHERE id = v_row.id
        AND status IS DISTINCT FROM 'sent';
    END IF;

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_receipt_outbox_batch_v2(p_limit integer,p_sms boolean,p_email boolean,p_whatsapp boolean)
RETURNS SETOF public.customer_receipt_outbox LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;
  UPDATE public.customer_receipt_outbox SET status='failed',delivery_disposition='uncertain',
    last_error='Delivery outcome unknown after worker interruption; reconcile before retry',claimed_at=NULL
  WHERE whatsapp_transport IS NULL AND status='sending' AND COALESCE(claimed_at,created_at)<now()-interval '15 minutes';
  RETURN QUERY WITH picked AS (
    SELECT o.id FROM public.customer_receipt_outbox o WHERE o.whatsapp_transport IS NULL AND o.status IN ('pending','failed')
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
  WHERE id=p_id AND whatsapp_transport IS NULL AND status='sending' AND attempt_count=p_attempt;
  GET DIAGNOSTICS affected=ROW_COUNT;
  IF affected=1 THEN RETURN true; END IF;
  RETURN EXISTS (SELECT 1 FROM public.customer_receipt_outbox WHERE id=p_id AND whatsapp_transport IS NULL AND attempt_count=p_attempt
    AND delivery_disposition=p_disposition AND provider_message_id IS NOT DISTINCT FROM p_provider_message_id);
END $$;
