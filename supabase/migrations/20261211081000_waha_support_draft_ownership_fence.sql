-- Carry the exact ownership epoch from selection through persistence.
-- A takeover followed by release still invalidates previously prepared work.
REVOKE INSERT ON private.gtr_waha_support_drafts FROM service_role;
DROP FUNCTION public.store_gtr_waha_support_draft(text,text,bigint,text,text,text);
DROP TRIGGER guard_gtr_waha_support_draft_ownership ON private.gtr_waha_support_drafts;
DROP FUNCTION private.guard_gtr_waha_support_draft_ownership();

CREATE OR REPLACE FUNCTION public.next_gtr_waha_support_event(p_session text, p_account_id text, p_generation bigint)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT i.event || jsonb_build_object('ownershipVersion', c.ownership_version)
  FROM private.gtr_waha_event_inbox i
  JOIN private.gtr_waha_account_binding b
    ON (b.session, b.account_id, b.generation) = (i.session, i.account_id, i.generation)
  JOIN private.gtr_waha_support_conversations c
    ON c.account_id = i.account_id AND c.sender = i.event->>'sender'
  WHERE current_user = 'service_role' AND b.enabled AND c.assigned_to IS NULL
    AND i.session = p_session AND i.account_id = p_account_id AND i.generation = p_generation
    AND i.event->>'kind' = 'inbound'
    AND NOT EXISTS (SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id = i.account_id)
    AND NOT EXISTS (
      SELECT 1 FROM private.gtr_waha_support_drafts d
      WHERE (d.session, d.account_id, d.generation, d.event_key) = (i.session, i.account_id, i.generation, i.event_key)
    )
  ORDER BY i.received_at, i.event_key LIMIT 1;
$$;

CREATE FUNCTION public.store_gtr_waha_support_draft(p_session text,p_account_id text,p_generation bigint,p_event_key text,p_kind text,p_text text,p_ownership_version bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  existing private.gtr_waha_support_drafts%ROWTYPE;
  conversation private.gtr_waha_support_conversations%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('help','catalog','handoff') OR p_text IS NULL OR length(trim(p_text)) NOT BETWEEN 1 AND 2048 OR length(p_text)>2048 OR octet_length(p_text)>8192 THEN RETURN 'invalid'; END IF;
  SELECT c.* INTO conversation
  FROM private.gtr_waha_event_inbox i
  JOIN private.gtr_waha_account_binding b
    ON (b.session,b.account_id,b.generation)=(i.session,i.account_id,i.generation)
  JOIN private.gtr_waha_support_conversations c
    ON c.account_id=i.account_id AND c.sender=i.event->>'sender'
  WHERE (i.session,i.account_id,i.generation,i.event_key)=(p_session,p_account_id,p_generation,p_event_key)
    AND i.event->>'kind'='inbound' AND b.enabled
    AND NOT EXISTS (SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=i.account_id)
  FOR SHARE OF c;
  IF NOT FOUND THEN RETURN 'inactive'; END IF;
  IF conversation.assigned_to IS NOT NULL
    OR conversation.ownership_version IS DISTINCT FROM p_ownership_version THEN RETURN 'conflict'; END IF;
  INSERT INTO private.gtr_waha_support_drafts(session,account_id,generation,event_key,draft_kind,draft_text)
    VALUES(p_session,p_account_id,p_generation,p_event_key,p_kind,p_text) ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN 'stored'; END IF;
  SELECT * INTO existing FROM private.gtr_waha_support_drafts d WHERE (d.session,d.account_id,d.generation,d.event_key)=(p_session,p_account_id,p_generation,p_event_key);
  IF existing.draft_kind IS NOT DISTINCT FROM p_kind AND existing.draft_text IS NOT DISTINCT FROM p_text THEN RETURN 'duplicate'; END IF;
  RETURN 'conflict';
END $$;
REVOKE ALL ON FUNCTION public.store_gtr_waha_support_draft(text,text,bigint,text,text,text,bigint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.store_gtr_waha_support_draft(text,text,bigint,text,text,text,bigint) TO service_role;

NOTIFY pgrst, 'reload schema';
