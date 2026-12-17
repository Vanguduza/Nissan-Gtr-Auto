-- Staff may approve one exact draft under the current conversation ownership.
ALTER TABLE private.gtr_waha_support_drafts
  ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD CONSTRAINT gtr_waha_support_drafts_review_id UNIQUE (id);

CREATE TABLE private.gtr_waha_support_approvals (
  draft_id uuid PRIMARY KEY REFERENCES private.gtr_waha_support_drafts(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES private.gtr_waha_support_conversations(id),
  ownership_version bigint NOT NULL CHECK (ownership_version > 0),
  approved_by uuid NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  approved_text text NOT NULL CHECK (length(trim(approved_text)) BETWEEN 1 AND 2048
    AND length(approved_text) <= 2048 AND octet_length(approved_text) <= 8192)
);
ALTER TABLE private.gtr_waha_support_approvals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_waha_support_approvals FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.approve_gtr_waha_support_draft(
  p_draft_id uuid,p_expected_version bigint,p_text text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := private.require_gtr_waha_chat_staff();
  conversation private.gtr_waha_support_conversations%ROWTYPE;
BEGIN
  IF p_text IS NULL OR regexp_replace(p_text,E'[\n\r\t]','','g') ~ '[[:cntrl:]]'
    OR btrim(p_text, E' \n\r\t') = ''
    OR length(p_text) > 2048 OR octet_length(p_text) > 8192 THEN
    RAISE EXCEPTION 'Invalid response draft' USING ERRCODE='22023';
  END IF;

  SELECT c.* INTO conversation
  FROM private.gtr_waha_support_drafts d
  JOIN private.gtr_waha_event_inbox i
    ON (i.session,i.account_id,i.generation,i.event_key)=(d.session,d.account_id,d.generation,d.event_key)
  JOIN private.gtr_waha_support_conversations c ON c.account_id=i.account_id AND c.sender=i.event->>'sender'
  WHERE d.id=p_draft_id FOR UPDATE OF c;
  IF NOT FOUND OR conversation.assigned_to IS DISTINCT FROM actor
    OR conversation.ownership_version IS DISTINCT FROM p_expected_version THEN RETURN false; END IF;

  INSERT INTO private.gtr_waha_support_approvals(
    draft_id,conversation_id,ownership_version,approved_by,approved_text
  ) VALUES (p_draft_id,conversation.id,p_expected_version,actor,p_text) ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN true; END IF;

  RETURN EXISTS (
    SELECT 1 FROM private.gtr_waha_support_approvals a
    WHERE a.draft_id=p_draft_id AND a.approved_by=actor
      AND a.ownership_version=p_expected_version AND a.approved_text=p_text
  );
END;
$$;
REVOKE ALL ON FUNCTION public.approve_gtr_waha_support_draft(uuid,bigint,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.approve_gtr_waha_support_draft(uuid,bigint,text) TO authenticated;

DROP FUNCTION public.list_gtr_waha_support_messages(uuid,integer);

CREATE FUNCTION public.list_gtr_waha_support_messages(p_conversation_id uuid, p_limit integer DEFAULT 50)
RETURNS TABLE (received_at timestamptz, message_text text, draft_kind text, draft_text text, product_ids uuid[],
  draft_id uuid, approved_text text, approved_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.require_gtr_waha_chat_staff();
  RETURN QUERY SELECT i.received_at, i.event->>'text', d.draft_kind, d.draft_text, coalesce(d.product_ids,'{}'::uuid[]),
    d.id, r.approved_text, r.approved_at
  FROM private.gtr_waha_support_conversations c
  JOIN private.gtr_waha_event_inbox i ON i.account_id = c.account_id
    AND i.event->>'sender' = c.sender AND i.event->>'kind' = 'inbound'
  LEFT JOIN private.gtr_waha_support_drafts d
    ON (d.session, d.account_id, d.generation, d.event_key) = (i.session, i.account_id, i.generation, i.event_key)
  LEFT JOIN private.gtr_waha_support_approvals r ON r.draft_id=d.id
  WHERE c.id = p_conversation_id
  ORDER BY i.received_at DESC, i.event_key DESC
  LIMIT least(greatest(coalesce(p_limit, 50), 1), 100);
END;
$$;
REVOKE ALL ON FUNCTION public.list_gtr_waha_support_messages(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_gtr_waha_support_messages(uuid, integer) TO authenticated;

NOTIFY pgrst, 'reload schema';
