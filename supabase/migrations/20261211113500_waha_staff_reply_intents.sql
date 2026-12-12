-- An explicit staff action queues one immutable approval for the exact linked
-- contact, verified inbound request, account generation and ownership epoch.
CREATE TABLE private.gtr_waha_support_reply_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  draft_id uuid NOT NULL UNIQUE REFERENCES private.gtr_waha_support_approvals(draft_id),
  customer_link_id uuid NOT NULL REFERENCES private.gtr_waha_customer_links(id),
  queued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL CHECK (expires_at > queued_at)
);
ALTER TABLE private.gtr_waha_support_reply_intents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_waha_support_reply_intents FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.queue_gtr_waha_support_reply(p_draft_id uuid, p_expected_version bigint)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid := private.require_gtr_waha_chat_staff();
  conversation private.gtr_waha_support_conversations%ROWTYPE;
  approved private.gtr_waha_support_approvals%ROWTYPE;
  inbound private.gtr_waha_event_inbox%ROWTYPE;
  linked private.gtr_waha_customer_links%ROWTYPE;
  reply_id uuid;
  request_at timestamptz;
BEGIN
  SELECT a.* INTO approved FROM private.gtr_waha_support_approvals a WHERE a.draft_id=p_draft_id;
  IF NOT FOUND OR approved.approved_by IS DISTINCT FROM actor
    OR approved.ownership_version IS DISTINCT FROM p_expected_version THEN RETURN NULL; END IF;

  SELECT c.* INTO conversation FROM private.gtr_waha_support_conversations c
  WHERE c.id=approved.conversation_id FOR UPDATE;
  IF NOT FOUND OR conversation.assigned_to IS DISTINCT FROM actor
    OR conversation.ownership_version IS DISTINCT FROM p_expected_version THEN RETURN NULL; END IF;

  SELECT q.id INTO reply_id FROM private.gtr_waha_support_reply_intents q WHERE q.draft_id=p_draft_id;
  IF FOUND THEN RETURN reply_id; END IF;

  SELECT i.* INTO inbound
  FROM private.gtr_waha_support_drafts d
  JOIN private.gtr_waha_event_inbox i
    ON (i.session,i.account_id,i.generation,i.event_key)=(d.session,d.account_id,d.generation,d.event_key)
  JOIN private.gtr_waha_account_binding b
    ON (b.session,b.account_id,b.generation)=(i.session,i.account_id,i.generation) AND b.enabled
  WHERE d.id=p_draft_id AND i.account_id=conversation.account_id
    AND i.event->>'kind'='inbound' AND i.event->>'sender'=conversation.sender
    AND NOT EXISTS (SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=i.account_id)
  FOR SHARE OF b;
  IF NOT FOUND OR inbound.event->>'sentAt' IS NULL THEN RETURN NULL; END IF;

  SELECT l.* INTO linked FROM private.gtr_waha_customer_links l
  WHERE (l.session,l.account_id,l.generation,l.sender) =
    (inbound.session,inbound.account_id,inbound.generation,conversation.sender)
    AND l.revoked_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  request_at := to_timestamp((inbound.event->>'sentAt')::bigint);
  IF request_at <= linked.linked_at OR request_at > now()
    OR request_at + interval '24 hours' <= now() THEN RETURN NULL; END IF;

  INSERT INTO private.gtr_waha_support_reply_intents(draft_id,customer_link_id,expires_at)
  VALUES (p_draft_id,linked.id,request_at+interval '24 hours')
  RETURNING id INTO reply_id;
  RETURN reply_id;
END;
$$;
REVOKE ALL ON FUNCTION public.queue_gtr_waha_support_reply(uuid,bigint) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.queue_gtr_waha_support_reply(uuid,bigint) TO authenticated;

ALTER TABLE private.gtr_waha_support_reply_intents
  ADD COLUMN admission_token uuid UNIQUE,
  ADD COLUMN admitted_at timestamptz,
  ADD COLUMN completed_at timestamptz,
  ADD COLUMN outcome text CHECK (outcome IN ('submitted','uncertain')),
  ADD COLUMN provider_message_id text UNIQUE CHECK (length(provider_message_id)<=512
    AND provider_message_id ~ '^[a-zA-Z0-9_@.:-]+$'),
  ADD CHECK ((admission_token IS NULL) = (admitted_at IS NULL)),
  ADD CHECK ((completed_at IS NULL) = (outcome IS NULL)),
  ADD CHECK ((outcome IS NOT DISTINCT FROM 'submitted') = (provider_message_id IS NOT NULL)),
  ADD CHECK (completed_at IS NULL OR admitted_at IS NOT NULL);

-- A transport worker calls this once, after its live WAHA identity and
-- restriction checks. An admitted intent must never be reissued if its
-- sender fails to record an outcome.
CREATE FUNCTION public.admit_gtr_waha_support_reply(
  p_intent_id uuid, p_session text, p_account_id text, p_generation bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  conversation private.gtr_waha_support_conversations%ROWTYPE;
  approved private.gtr_waha_support_approvals%ROWTYPE;
  issued uuid;
  recipient text;
BEGIN
  SELECT a.* INTO approved FROM private.gtr_waha_support_reply_intents q
  JOIN private.gtr_waha_support_approvals a ON a.draft_id=q.draft_id
  WHERE q.id=p_intent_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT c.* INTO conversation FROM private.gtr_waha_support_conversations c
  WHERE c.id=approved.conversation_id FOR UPDATE;
  IF NOT FOUND OR conversation.assigned_to IS DISTINCT FROM approved.approved_by
    OR conversation.ownership_version IS DISTINCT FROM approved.ownership_version THEN RETURN NULL; END IF;
  PERFORM 1 FROM private.gtr_waha_account_binding b
  WHERE (b.session,b.account_id,b.generation)=(p_session,p_account_id,p_generation) AND b.enabled
    AND NOT EXISTS (SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=b.account_id)
  FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT l.sender INTO recipient FROM private.gtr_waha_support_reply_intents q
  JOIN private.gtr_waha_customer_links l ON l.id=q.customer_link_id
  WHERE q.id=p_intent_id AND l.revoked_at IS NULL
    AND (l.session,l.account_id,l.generation,l.sender) =
      (p_session,p_account_id,p_generation,conversation.sender)
  FOR SHARE OF l;
  IF NOT FOUND THEN RETURN NULL; END IF;

  UPDATE private.gtr_waha_support_reply_intents q
  SET admission_token=gen_random_uuid(), admitted_at=clock_timestamp()
  WHERE q.id=p_intent_id AND q.admission_token IS NULL AND q.expires_at>clock_timestamp()
  RETURNING q.admission_token INTO issued;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('token',issued,'recipient',recipient,'text',approved.approved_text);
END;
$$;
REVOKE ALL ON FUNCTION public.admit_gtr_waha_support_reply(uuid,text,text,bigint) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admit_gtr_waha_support_reply(uuid,text,text,bigint) TO service_role;

CREATE FUNCTION public.finish_gtr_waha_support_reply(
  p_intent_id uuid, p_token uuid, p_provider_message_id text DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF p_provider_message_id IS NOT NULL AND (length(p_provider_message_id)>512
    OR p_provider_message_id !~ '^[a-zA-Z0-9_@.:-]+$') THEN
    RETURN false;
  END IF;
  UPDATE private.gtr_waha_support_reply_intents q
  SET completed_at=clock_timestamp(),
    outcome=CASE WHEN p_provider_message_id IS NULL THEN 'uncertain' ELSE 'submitted' END,
    provider_message_id=p_provider_message_id
  WHERE q.id=p_intent_id AND q.admission_token=p_token AND q.completed_at IS NULL;
  IF FOUND THEN RETURN true; END IF;
  RETURN EXISTS (
    SELECT 1 FROM private.gtr_waha_support_reply_intents q
    WHERE q.id=p_intent_id AND q.admission_token=p_token AND q.completed_at IS NOT NULL
      AND q.provider_message_id IS NOT DISTINCT FROM p_provider_message_id
  );
EXCEPTION WHEN unique_violation THEN
  -- Conflicting provider identity is ambiguous. The worker may record
  -- uncertainty using the same token, but may not send again.
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION public.finish_gtr_waha_support_reply(uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.finish_gtr_waha_support_reply(uuid,uuid,text) TO service_role;

NOTIFY pgrst, 'reload schema';
