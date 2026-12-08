-- Preserve provider-uncertain outcomes instead of automatically resending them.
ALTER TABLE public.sms_outbox
 ADD COLUMN requires_reconciliation boolean NOT NULL DEFAULT false,
 ADD COLUMN retry_not_before timestamptz,
 ADD COLUMN submitted_channel text CHECK (submitted_channel IN ('sms','whatsapp')),
 ADD COLUMN reconciliation_evidence text,
 ADD COLUMN reconciled_at timestamptz;

-- Legacy failed/sending attempts cannot be assumed to have had no provider effect.
-- Retain original data/status and quarantine only already attempted rows.
UPDATE public.sms_outbox
 SET requires_reconciliation=true
 WHERE status IN ('sending','failed') AND attempt_count>0;

CREATE FUNCTION public.claim_sms_outbox_batch_v2(
 p_limit integer DEFAULT 1,p_sms_available boolean DEFAULT false,p_whatsapp_available boolean DEFAULT false
) RETURNS SETOF public.sms_outbox LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN
   RAISE EXCEPTION 'service_role required' USING ERRCODE='42501';
 END IF;
 UPDATE public.sms_outbox SET status='failed',requires_reconciliation=true,
   last_error='Unconfirmed previous submission; reconciliation required',claimed_at=NULL
 WHERE status='sending' AND COALESCE(claimed_at,created_at)<now()-interval '15 minutes';
 RETURN QUERY WITH picked AS (
  SELECT o.id FROM public.sms_outbox o
  WHERE o.status IN ('pending','failed') AND NOT o.requires_reconciliation
    AND o.attempt_count<8 AND COALESCE(o.retry_not_before,'-infinity'::timestamptz)<=now()
    AND (COALESCE(p_sms_available,false) OR
      (o.channel='whatsapp' AND COALESCE(p_whatsapp_available,false)))
  ORDER BY o.created_at,o.id LIMIT least(100,greatest(1,coalesce(p_limit,1)))
  FOR UPDATE OF o SKIP LOCKED
 )
 UPDATE public.sms_outbox o SET status='sending',attempt_count=o.attempt_count+1,
    last_error=NULL,claimed_at=now(),retry_not_before=NULL
 FROM picked WHERE o.id=picked.id RETURNING o.*;
END $$;
REVOKE ALL ON FUNCTION public.claim_sms_outbox_batch_v2(integer,boolean,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_sms_outbox_batch_v2(integer,boolean,boolean) TO service_role;

CREATE FUNCTION public.finish_sms_outbox_attempt(
 p_id uuid,p_attempt integer,p_disposition text,p_channel text DEFAULT NULL,
 p_provider_message_id text DEFAULT NULL,p_error text DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE r public.sms_outbox%ROWTYPE;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN
   RAISE EXCEPTION 'service_role required' USING ERRCODE='42501';
 END IF;
 IF p_disposition IS NULL OR p_disposition NOT IN ('submitted','rejected','uncertain') OR p_attempt IS NULL OR p_attempt<1 THEN
   RAISE EXCEPTION 'invalid outbox disposition' USING ERRCODE='22023';
 END IF;
 IF p_disposition='submitted' AND (p_channel IS NULL OR p_channel NOT IN ('sms','whatsapp') OR
    nullif(btrim(p_provider_message_id),'') IS NULL OR length(p_provider_message_id)>512) THEN
   RAISE EXCEPTION 'submission requires a provider receipt and channel' USING ERRCODE='22023';
 END IF;
 SELECT * INTO r FROM public.sms_outbox WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR r.attempt_count<>p_attempt THEN RETURN false; END IF;
 IF r.status='sent' THEN
   RETURN coalesce(p_disposition='submitted' AND r.provider_message_id=p_provider_message_id AND r.submitted_channel=p_channel,false);
 END IF;
 IF r.status<>'sending' OR r.requires_reconciliation THEN RETURN false; END IF;
 UPDATE public.sms_outbox
 SET status=CASE WHEN p_disposition='submitted' THEN 'sent'::public.sms_outbox_status ELSE 'failed'::public.sms_outbox_status END,
   provider_message_id=CASE WHEN p_disposition='submitted' THEN p_provider_message_id ELSE NULL END,
   submitted_channel=CASE WHEN p_disposition='submitted' THEN p_channel ELSE NULL END,
   sent_at=CASE WHEN p_disposition='submitted' THEN now() ELSE NULL END,
   requires_reconciliation=p_disposition='uncertain',
   retry_not_before=CASE WHEN p_disposition='rejected' THEN now()+interval '5 minutes' ELSE NULL END,
   last_error=CASE WHEN p_disposition='submitted' THEN NULL ELSE left(coalesce(p_error,p_disposition),2000) END,
   claimed_at=NULL
 WHERE id=p_id;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.finish_sms_outbox_attempt(uuid,integer,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finish_sms_outbox_attempt(uuid,integer,text,text,text,text) TO service_role;

-- Explicit reconciliation must name the exact attempt and cite independent evidence.
-- A confirmed submission is never automatically retried.
CREATE FUNCTION public.resolve_sms_outbox_attempt(
 p_id uuid,p_attempt integer,p_disposition text,p_evidence text,
 p_channel text DEFAULT NULL,p_provider_message_id text DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN
   RAISE EXCEPTION 'service_role required' USING ERRCODE='42501';
 END IF;
 IF p_attempt IS NULL OR p_attempt<1 OR p_disposition IS NULL OR
    p_disposition NOT IN ('submitted','not_submitted') OR
    p_evidence IS NULL OR p_evidence !~ '^[A-Za-z0-9_.:-]{8,128}$' THEN
   RAISE EXCEPTION 'exact attempt and reconciliation evidence required' USING ERRCODE='22023';
 END IF;
 IF p_disposition='submitted' AND (p_channel IS NULL OR p_channel NOT IN ('sms','whatsapp') OR
    nullif(btrim(p_provider_message_id),'') IS NULL OR length(p_provider_message_id)>512) THEN
   RAISE EXCEPTION 'submission requires a provider receipt and channel' USING ERRCODE='22023';
 END IF;
 UPDATE public.sms_outbox SET status=CASE WHEN p_disposition='submitted' THEN 'sent'::public.sms_outbox_status ELSE 'failed'::public.sms_outbox_status END,
   requires_reconciliation=false,reconciliation_evidence=p_evidence,reconciled_at=now(),
   provider_message_id=CASE WHEN p_disposition='submitted' THEN p_provider_message_id ELSE NULL END,
   submitted_channel=CASE WHEN p_disposition='submitted' THEN p_channel ELSE NULL END,
   sent_at=CASE WHEN p_disposition='submitted' THEN now() ELSE NULL END,
   retry_not_before=CASE WHEN p_disposition='not_submitted' THEN now() ELSE NULL END,
   last_error=CASE WHEN p_disposition='submitted' THEN NULL ELSE 'Verified not submitted; retry permitted' END,
   claimed_at=NULL
 WHERE id=p_id AND attempt_count=p_attempt AND requires_reconciliation AND status IN ('sending','failed');
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.resolve_sms_outbox_attempt(uuid,integer,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_sms_outbox_attempt(uuid,integer,text,text,text,text) TO service_role;

-- Old worker interfaces remain callable, but cannot reclaim uncertain effects.
CREATE OR REPLACE FUNCTION public.claim_sms_outbox_batch(p_limit integer DEFAULT 50)
RETURNS SETOF public.sms_outbox LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;
 RAISE EXCEPTION 'use claim_sms_outbox_batch_v2 for real sends';
END $$;
REVOKE ALL ON FUNCTION public.claim_sms_outbox_batch(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_sms_outbox_batch(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_sms_outbox(
 p_id uuid,p_success boolean,p_error text DEFAULT NULL,p_provider_message_id text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r public.sms_outbox%ROWTYPE;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;
 SELECT * INTO r FROM public.sms_outbox WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR r.status<>'sending' OR r.requires_reconciliation THEN
   RAISE EXCEPTION 'active unambiguous claim required';
 END IF;
 -- Legacy callers have no channel/attempt receipt and cannot safely assert
 -- successful fallback. Require the new explicit interface for real sends.
 IF p_success THEN RAISE EXCEPTION 'use finish_sms_outbox_attempt with exact attempt, channel and receipt'; END IF;
 PERFORM public.finish_sms_outbox_attempt(p_id,r.attempt_count,'uncertain',NULL,NULL,'Legacy completion requires reconciliation');
END $$;
REVOKE ALL ON FUNCTION public.complete_sms_outbox(uuid,boolean,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.complete_sms_outbox(uuid,boolean,text,text) TO service_role;

-- Local test stub never touches provider-uncertain rows.
CREATE OR REPLACE FUNCTION public.drain_sms_outbox_batch(p_limit integer DEFAULT 50,p_stub_success boolean DEFAULT true)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r public.sms_outbox%ROWTYPE; n integer:=0;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service_role required'; END IF;
 FOR r IN SELECT * FROM public.sms_outbox
   WHERE status IN ('pending','failed') AND NOT requires_reconciliation AND attempt_count<8
   ORDER BY created_at,id LIMIT least(100,greatest(1,coalesce(p_limit,50))) FOR UPDATE SKIP LOCKED
 LOOP
   UPDATE public.sms_outbox SET
     status=CASE WHEN p_stub_success THEN 'sent'::public.sms_outbox_status ELSE 'failed'::public.sms_outbox_status END,
     attempt_count=attempt_count+1,
     last_error=CASE WHEN p_stub_success THEN NULL ELSE 'stub SMS gateway failed' END,
     sent_at=CASE WHEN p_stub_success THEN now() ELSE NULL END,
     provider_message_id=CASE WHEN p_stub_success THEN 'stub-'||id::text ELSE NULL END,
     submitted_channel=CASE WHEN p_stub_success THEN channel ELSE NULL END,claimed_at=NULL
   WHERE id=r.id;
   n:=n+1;
 END LOOP;
 RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.drain_sms_outbox_batch(integer,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.drain_sms_outbox_batch(integer,boolean) TO service_role;

