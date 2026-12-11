-- Preserve verified message creation times for customer conversation continuity.
CREATE OR REPLACE FUNCTION public.ingest_gtr_waha_event(p_session text,p_account_id text,p_generation bigint,p_event jsonb)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE k text; mid text; stage text; sender text; body text; kind text; previous jsonb; expected jsonb;
BEGIN
  IF current_user <> 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
  IF p_event IS NULL OR jsonb_typeof(p_event)<>'object' OR octet_length(p_event::text)>20000 THEN RETURN 'invalid'; END IF;
  k:=p_event->>'key'; kind:=p_event->>'kind'; mid:=p_event->>'messageId';
  IF k IS NULL OR length(k)>600 THEN RETURN 'invalid'; END IF;
  IF kind='ack' THEN
    stage:=p_event->>'stage';
    IF mid IS NULL OR length(mid)>512 OR mid !~ '^[a-zA-Z0-9_@.:-]+$' OR stage IS NULL OR stage NOT IN ('provider_accepted','delivered','read') OR k IS DISTINCT FROM p_session||':'||mid||':'||stage OR p_event IS DISTINCT FROM jsonb_build_object('kind',kind,'key',k,'messageId',mid,'stage',stage) THEN RETURN 'invalid'; END IF;
  ELSIF kind='inbound' THEN
    sender:=p_event->>'sender'; body:=p_event->>'text';
    expected:=jsonb_build_object('kind',kind,'key',k,'messageId',mid,'sender',sender,'text',body);
    IF p_event ? 'sentAt' THEN
      IF jsonb_typeof(p_event->'sentAt') IS DISTINCT FROM 'number' OR p_event->>'sentAt' !~ '^[1-4][0-9]{9}$'
      THEN RETURN 'invalid'; END IF;
      expected:=expected||jsonb_build_object('sentAt',p_event->'sentAt');
    END IF;
    IF mid IS NULL OR length(mid)>512 OR mid !~ '^[a-zA-Z0-9_@.:-]+$' OR sender IS NULL OR sender !~ '^[0-9]+@(c\.us|lid)$' OR body IS NULL OR length(body)>4096 OR trim(body)='' OR k IS DISTINCT FROM p_session||':'||mid OR p_event IS DISTINCT FROM expected THEN RETURN 'invalid'; END IF;
  ELSIF kind='hold' THEN
    IF left(k,length(p_session)+1) IS DISTINCT FROM p_session||':' OR length(substring(k FROM length(p_session)+2))>512 OR substring(k FROM length(p_session)+2) !~ '^[a-zA-Z0-9_@.:-]+$' OR p_event IS DISTINCT FROM jsonb_build_object('kind',kind,'key',k) THEN RETURN 'invalid'; END IF;
  ELSE RETURN 'invalid'; END IF;
  IF NOT EXISTS(SELECT 1 FROM private.gtr_waha_account_binding b WHERE b.session=p_session AND b.account_id=p_account_id AND b.generation=p_generation AND b.enabled) THEN RETURN 'inactive'; END IF;
  INSERT INTO private.gtr_waha_event_inbox(session,account_id,generation,event_key,event)
    VALUES(p_session,p_account_id,p_generation,k,p_event) ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN 'stored'; END IF;
  SELECT i.event INTO previous FROM private.gtr_waha_event_inbox i WHERE i.session=p_session AND i.account_id=p_account_id AND i.generation=p_generation AND i.event_key=k;
  IF previous IS NOT DISTINCT FROM p_event THEN RETURN 'duplicate'; END IF;
  -- Older events can replay after deployment with the extra field. Keep the
  -- original record; a later replay cannot add a date to customer history.
  IF kind='inbound' AND (NOT(previous ? 'sentAt') OR NOT(p_event ? 'sentAt'))
    AND previous-'sentAt'=p_event-'sentAt' THEN RETURN 'duplicate'; END IF;
  RETURN 'conflict';
END $$;

CREATE INDEX gtr_waha_inbound_history_by_sender
  ON private.gtr_waha_event_inbox (session,account_id,generation,(event->>'sender'),received_at DESC,event_key DESC)
  WHERE event->>'kind'='inbound' AND event ? 'sentAt';

-- Only the owner of an active explicit link can read its post-confirmation
-- inbound history. Staff drafts, link proofs, and earlier history stay private.
CREATE FUNCTION public.list_my_gtr_waha_messages(p_limit integer DEFAULT 25)
RETURNS TABLE (received_at timestamptz, message_text text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=private.verified_gtr_waha_link_customer();
BEGIN
  IF actor IS NULL THEN RETURN; END IF;
  RETURN QUERY
    SELECT e.received_at,e.event->>'text'
    FROM private.gtr_waha_customer_links l
    JOIN private.gtr_waha_account_binding b USING (session,account_id,generation)
    JOIN private.gtr_waha_event_inbox e USING (session,account_id,generation)
    WHERE l.customer_user_id=actor AND l.revoked_at IS NULL AND b.enabled
      AND e.event->>'kind'='inbound' AND e.event->>'sender'=l.sender
      AND e.received_at>=l.linked_at AND e.event ? 'sentAt'
      AND CASE WHEN jsonb_typeof(e.event->'sentAt')='number' AND e.event->>'sentAt' ~ '^[1-4][0-9]{9}$'
        THEN (e.event->>'sentAt')::bigint>extract(epoch FROM l.linked_at) ELSE false END
    ORDER BY e.received_at DESC,e.event_key DESC
    LIMIT least(greatest(coalesce(p_limit,25),1),50);
END;
$$;
REVOKE ALL ON FUNCTION public.list_my_gtr_waha_messages(integer)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.list_my_gtr_waha_messages(integer) TO authenticated;
NOTIFY pgrst,'reload schema';
