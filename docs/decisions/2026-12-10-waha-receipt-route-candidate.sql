-- Hybrid transport candidate: no production route is enabled by this migration.
-- Legacy channels and Meta configuration retain their original behaviour.
ALTER TABLE public.customer_receipt_outbox ADD COLUMN whatsapp_transport text;
ALTER TABLE public.customer_receipt_outbox ADD CONSTRAINT gtr_receipt_whatsapp_transport_check
  CHECK (whatsapp_transport IS NULL OR (channel='whatsapp' AND whatsapp_transport='waha_gows'));

CREATE TABLE private.gtr_waha_receipt_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  enabled boolean NOT NULL DEFAULT false,
  session text NOT NULL CHECK(session ~ '^[a-zA-Z0-9_-]{1,64}$')
);
ALTER TABLE private.gtr_waha_receipt_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_waha_receipt_config FROM PUBLIC,anon,authenticated,service_role;
INSERT INTO private.gtr_waha_receipt_config(singleton,enabled,session) VALUES(true,false,'nissan-gtr');

CREATE TABLE private.gtr_waha_receipt_routes (
  outbox_id uuid PRIMARY KEY REFERENCES public.customer_receipt_outbox(id) ON DELETE CASCADE,
  consented_by uuid NOT NULL,
  recipient text NOT NULL CHECK(recipient ~ '^\+[1-9][0-9]{7,14}$'),
  session text NOT NULL CHECK(session ~ '^[a-zA-Z0-9_-]{1,64}$'),
  consent_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','held','submitting','submitted','uncertain','revoked')),
  attempt integer,
  provider_message_id text,
  CONSTRAINT gtr_waha_submission_receipt CHECK (
    (state='submitted' AND provider_message_id IS NOT NULL AND length(provider_message_id) BETWEEN 1 AND 512)
    OR (state<>'submitted' AND provider_message_id IS NULL))
);
ALTER TABLE private.gtr_waha_receipt_routes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_waha_receipt_routes FROM PUBLIC,anon,authenticated,service_role;

-- No rebind to a different provider after any WAHA selection.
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

-- Explicit customer request only: a default-enabled receipt preference, staff
-- supplied number, or phone fallback does not establish WAHA consent.
CREATE FUNCTION public.request_waha_receipt(p_outbox_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE o public.customer_receipt_outbox%ROWTYPE; v_session text; actor uuid:=auth.uid();
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR actor IS NULL THEN RAISE EXCEPTION 'Authenticated customer required'; END IF;
  SELECT session INTO v_session FROM private.gtr_waha_receipt_config WHERE singleton AND enabled;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO o FROM public.customer_receipt_outbox WHERE id=p_outbox_id FOR UPDATE;
  IF NOT FOUND OR o.channel<>'whatsapp' OR o.status<>'pending' OR o.attempt_count<>0 OR o.whatsapp_transport IS NOT NULL THEN RETURN false; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.sales_invoices i
    JOIN public.customers c ON c.id=i.customer_id
    JOIN auth.users u ON u.id=c.profile_id
    WHERE i.id=o.document_id AND i.status='posted' AND u.id=actor AND c.whatsapp_receipts
      AND u.phone_confirmed_at IS NOT NULL AND o.recipient ~ '^\+[1-9][0-9]{7,14}$'
      AND ltrim(u.phone,'+')=substring(o.recipient FROM 2)) THEN RETURN false; END IF;
  INSERT INTO private.gtr_waha_receipt_routes(outbox_id,consented_by,recipient,session)
    VALUES(o.id,actor,o.recipient,v_session);
  UPDATE public.customer_receipt_outbox SET whatsapp_transport='waha_gows' WHERE id=o.id;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.request_waha_receipt(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.request_waha_receipt(uuid) TO authenticated;

CREATE FUNCTION public.revoke_waha_receipt(p_outbox_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE affected integer;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR auth.uid() IS NULL THEN RAISE EXCEPTION 'Authenticated customer required'; END IF;
  UPDATE private.gtr_waha_receipt_routes SET revoked_at=COALESCE(revoked_at,now()),
    state=CASE WHEN state IN ('queued','held') THEN 'revoked' ELSE state END
  WHERE outbox_id=p_outbox_id AND consented_by=auth.uid();
  GET DIAGNOSTICS affected=ROW_COUNT;
  RETURN affected=1;
END $$;
REVOKE ALL ON FUNCTION public.revoke_waha_receipt(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.revoke_waha_receipt(uuid) TO authenticated;

-- Claim exactly one route, preserving the existing receipt integrity predicate.
CREATE FUNCTION public.claim_waha_receipt(p_session text) RETURNS SETOF public.customer_receipt_outbox
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE o public.customer_receipt_outbox%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;
  IF NOT EXISTS(SELECT 1 FROM private.gtr_waha_receipt_config WHERE singleton AND enabled AND session=p_session) THEN RETURN; END IF;
  -- Interrupted submissions are not safe to repeat.
  WITH stale AS (
    UPDATE public.customer_receipt_outbox SET status='failed',delivery_disposition='uncertain',
      claimed_at=NULL,last_error='WAHA submission interrupted; reconciliation required'
    WHERE whatsapp_transport='waha_gows' AND status='sending' AND COALESCE(claimed_at,created_at)<now()-interval '15 minutes'
    RETURNING id
  ) UPDATE private.gtr_waha_receipt_routes r SET state='uncertain' FROM stale WHERE r.outbox_id=stale.id AND r.state='submitting';
  SELECT x.* INTO o FROM public.customer_receipt_outbox x
    JOIN private.gtr_waha_receipt_routes r ON r.outbox_id=x.id
    JOIN public.sales_invoices i ON i.id=x.document_id
    JOIN public.customers c ON c.id=i.customer_id
    JOIN auth.users u ON u.id=c.profile_id AND u.id=r.consented_by
    JOIN public.receipt_pdf_artifacts a ON a.id=x.receipt_pdf_artifact_id AND a.document_id=x.document_id AND a.pdf_storage_path=x.pdf_storage_path
  WHERE x.whatsapp_transport='waha_gows' AND x.channel='whatsapp' AND x.status='pending'
    AND r.state='queued' AND r.revoked_at IS NULL AND r.session=p_session AND r.recipient=x.recipient
    AND c.whatsapp_receipts AND u.phone_confirmed_at IS NOT NULL AND ltrim(u.phone,'+')=substring(x.recipient FROM 2)
    AND x.delivery_disposition IS NULL AND x.attempt_count=0 AND x.download_url IS NOT NULL
    AND i.status='posted' AND a.source_amount_paid IS NOT DISTINCT FROM i.amount_paid AND a.signed_url_expires_at>now()
  ORDER BY x.created_at,x.id LIMIT 1 FOR UPDATE OF x,r SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.customer_receipt_outbox SET status='sending',attempt_count=attempt_count+1,claimed_at=now(),last_error=NULL
    WHERE id=o.id RETURNING * INTO o;
  UPDATE private.gtr_waha_receipt_routes SET state='submitting',attempt=o.attempt_count WHERE outbox_id=o.id;
  RETURN NEXT o;
END $$;
REVOKE ALL ON FUNCTION public.claim_waha_receipt(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_waha_receipt(text) TO service_role;

CREATE FUNCTION public.finish_waha_receipt(p_id uuid,p_attempt integer,p_disposition text,p_provider_message_id text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r private.gtr_waha_receipt_routes%ROWTYPE; o public.customer_receipt_outbox%ROWTYPE; target text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;
  IF p_disposition IS NULL OR p_disposition NOT IN ('submitted','uncertain','hold') THEN RAISE EXCEPTION 'Invalid WAHA disposition'; END IF;
  IF p_disposition='submitted' AND (NULLIF(trim(p_provider_message_id),'') IS NULL OR length(p_provider_message_id)>512) THEN RAISE EXCEPTION 'Provider receipt required'; END IF;
  IF p_disposition<>'submitted' AND p_provider_message_id IS NOT NULL THEN RAISE EXCEPTION 'Unexpected provider receipt'; END IF;
  SELECT * INTO o FROM public.customer_receipt_outbox WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR o.whatsapp_transport IS DISTINCT FROM 'waha_gows' OR o.attempt_count IS DISTINCT FROM p_attempt THEN RETURN false; END IF;
  SELECT * INTO r FROM private.gtr_waha_receipt_routes WHERE outbox_id=p_id FOR UPDATE;
  IF NOT FOUND OR r.attempt IS DISTINCT FROM p_attempt THEN RETURN false; END IF;
  target:=CASE WHEN p_disposition='hold' THEN 'held' ELSE p_disposition END;
  IF r.state=target AND r.provider_message_id IS NOT DISTINCT FROM p_provider_message_id THEN RETURN true; END IF;
  IF r.state<>'submitting' OR o.status<>'sending' THEN RETURN false; END IF;
  IF p_disposition='hold' THEN
    UPDATE public.customer_receipt_outbox SET status='pending',claimed_at=NULL,last_error='WAHA preflight held; no submission' WHERE id=p_id;
  ELSE
    IF NOT public.finish_receipt_outbox_attempt(p_id,p_attempt,p_disposition,p_provider_message_id,'WAHA submission not confirmed')
    THEN RAISE EXCEPTION 'WAHA receipt completion not confirmed'; END IF;
  END IF;
  UPDATE private.gtr_waha_receipt_routes SET state=target,provider_message_id=p_provider_message_id WHERE outbox_id=p_id;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.finish_waha_receipt(uuid,integer,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finish_waha_receipt(uuid,integer,text,text) TO service_role;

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
