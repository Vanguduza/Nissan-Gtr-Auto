-- Private review-only drafts. No send admission or outbound message operation.
CREATE TABLE private.gtr_waha_support_drafts (
  session text NOT NULL,
  account_id text NOT NULL,
  generation bigint NOT NULL,
  event_key text NOT NULL,
  draft_kind text NOT NULL CHECK(draft_kind IN ('help','catalog','handoff')),
  draft_text text NOT NULL CHECK(length(draft_text) BETWEEN 1 AND 2048 AND octet_length(draft_text)<=8192),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(session,account_id,generation,event_key),
  FOREIGN KEY(session,account_id,generation,event_key) REFERENCES private.gtr_waha_event_inbox(session,account_id,generation,event_key) ON DELETE CASCADE
);
ALTER TABLE private.gtr_waha_support_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_waha_support_drafts FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON private.gtr_waha_support_drafts TO service_role;

CREATE FUNCTION public.next_gtr_waha_support_event(p_session text,p_account_id text,p_generation bigint) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT i.event FROM private.gtr_waha_event_inbox i
  JOIN private.gtr_waha_account_binding b ON (b.session,b.account_id,b.generation)=(i.session,i.account_id,i.generation)
  WHERE current_user='service_role' AND b.enabled AND i.session=p_session AND i.account_id=p_account_id AND i.generation=p_generation
    AND i.event->>'kind'='inbound'
    AND i.event->>'sender' ~ '^[0-9]{1,20}@(c\.us|lid)$'
    AND NOT EXISTS(SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=i.account_id)
    AND NOT EXISTS(SELECT 1 FROM private.gtr_waha_support_drafts d WHERE (d.session,d.account_id,d.generation,d.event_key)=(i.session,i.account_id,i.generation,i.event_key))
  ORDER BY i.received_at,i.event_key LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.next_gtr_waha_support_event(text,text,bigint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.next_gtr_waha_support_event(text,text,bigint) TO service_role;

CREATE FUNCTION public.store_gtr_waha_support_draft(p_session text,p_account_id text,p_generation bigint,p_event_key text,p_kind text,p_text text) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE existing private.gtr_waha_support_drafts%ROWTYPE;
BEGIN
  IF current_user<>'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('help','catalog','handoff') OR p_text IS NULL OR length(trim(p_text)) NOT BETWEEN 1 AND 2048 OR length(p_text)>2048 OR octet_length(p_text)>8192 THEN RETURN 'invalid'; END IF;
  IF NOT EXISTS(SELECT 1 FROM private.gtr_waha_event_inbox i JOIN private.gtr_waha_account_binding b ON (b.session,b.account_id,b.generation)=(i.session,i.account_id,i.generation)
    WHERE i.session=p_session AND i.account_id=p_account_id AND i.generation=p_generation AND i.event_key=p_event_key AND i.event->>'kind'='inbound' AND b.enabled
    AND NOT EXISTS(SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=i.account_id)) THEN RETURN 'inactive'; END IF;
  INSERT INTO private.gtr_waha_support_drafts(session,account_id,generation,event_key,draft_kind,draft_text)
    VALUES(p_session,p_account_id,p_generation,p_event_key,p_kind,p_text) ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN 'stored'; END IF;
  SELECT * INTO existing FROM private.gtr_waha_support_drafts d WHERE (d.session,d.account_id,d.generation,d.event_key)=(p_session,p_account_id,p_generation,p_event_key);
  IF existing.draft_kind IS NOT DISTINCT FROM p_kind AND existing.draft_text IS NOT DISTINCT FROM p_text THEN RETURN 'duplicate'; END IF;
  RETURN 'conflict';
END $$;
REVOKE ALL ON FUNCTION public.store_gtr_waha_support_draft(text,text,bigint,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.store_gtr_waha_support_draft(text,text,bigint,text,text,text) TO service_role;
