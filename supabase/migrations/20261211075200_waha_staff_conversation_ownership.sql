-- Unlinked WAHA contacts retain their own staff conversation. An inbound
-- identifier never creates or links a registered customer's in-app chat.
CREATE TABLE private.gtr_waha_support_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL,
  sender text NOT NULL,
  last_message_at timestamptz NOT NULL,
  assigned_to uuid,
  ownership_version bigint NOT NULL DEFAULT 1 CHECK (ownership_version > 0),
  UNIQUE (account_id, sender)
);
ALTER TABLE private.gtr_waha_support_conversations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_waha_support_conversations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON private.gtr_waha_support_conversations TO service_role;

CREATE TABLE private.gtr_waha_support_ownership_events (
  conversation_id uuid NOT NULL REFERENCES private.gtr_waha_support_conversations(id),
  ownership_version bigint NOT NULL,
  actor_id uuid NOT NULL,
  assigned_to uuid,
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, ownership_version)
);
ALTER TABLE private.gtr_waha_support_ownership_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_waha_support_ownership_events FROM PUBLIC, anon, authenticated, service_role;

CREATE INDEX gtr_waha_support_conversation_activity
  ON private.gtr_waha_support_conversations (last_message_at DESC, id DESC);
CREATE INDEX gtr_waha_support_message_activity
  ON private.gtr_waha_event_inbox (account_id, (event->>'sender'), received_at DESC, event_key DESC)
  WHERE event->>'kind' = 'inbound';

CREATE FUNCTION private.project_gtr_waha_support_conversation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO private.gtr_waha_support_conversations (account_id, sender, last_message_at)
  VALUES (NEW.account_id, NEW.event->>'sender', NEW.received_at)
  ON CONFLICT (account_id, sender) DO UPDATE
    SET last_message_at = greatest(EXCLUDED.last_message_at, gtr_waha_support_conversations.last_message_at);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.project_gtr_waha_support_conversation() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER project_gtr_waha_support_conversation
AFTER INSERT ON private.gtr_waha_event_inbox
FOR EACH ROW WHEN (
  NEW.event->>'kind' = 'inbound' AND NEW.event->>'sender' ~ '^[0-9]{1,20}@(c\.us|lid)$'
)
EXECUTE FUNCTION private.project_gtr_waha_support_conversation();

INSERT INTO private.gtr_waha_support_conversations (account_id, sender, last_message_at)
SELECT i.account_id, i.event->>'sender', max(i.received_at)
FROM private.gtr_waha_event_inbox i
WHERE i.event->>'kind' = 'inbound' AND i.event->>'sender' ~ '^[0-9]{1,20}@(c\.us|lid)$'
GROUP BY i.account_id, i.event->>'sender'
ON CONFLICT (account_id, sender) DO UPDATE
  SET last_message_at = greatest(EXCLUDED.last_message_at, gtr_waha_support_conversations.last_message_at);

CREATE FUNCTION private.require_gtr_waha_chat_staff() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE actor uuid := auth.uid();
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR actor IS NULL
    OR coalesce(auth.jwt()->>'is_anonymous', 'false') = 'true'
    OR NOT coalesce(public.has_staff_role(public._chat_staff_roles()), false)
  THEN
    RAISE EXCEPTION 'Chat staff access required' USING ERRCODE = '42501';
  END IF;
  RETURN actor;
END;
$$;
REVOKE ALL ON FUNCTION private.require_gtr_waha_chat_staff() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.list_gtr_waha_support_conversations(p_limit integer DEFAULT 50)
RETURNS TABLE (
  id uuid, contact_suffix text, last_message_at timestamptz, assigned_to uuid, ownership_version bigint
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.require_gtr_waha_chat_staff();
  RETURN QUERY SELECT c.id, right(split_part(c.sender, '@', 1), 4), c.last_message_at,
    c.assigned_to, c.ownership_version
  FROM private.gtr_waha_support_conversations c
  ORDER BY c.last_message_at DESC, c.id DESC
  LIMIT least(greatest(coalesce(p_limit, 50), 1), 100);
END;
$$;
REVOKE ALL ON FUNCTION public.list_gtr_waha_support_conversations(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_gtr_waha_support_conversations(integer) TO authenticated;

CREATE FUNCTION public.list_gtr_waha_support_messages(p_conversation_id uuid, p_limit integer DEFAULT 50)
RETURNS TABLE (received_at timestamptz, message_text text, draft_kind text, draft_text text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.require_gtr_waha_chat_staff();
  RETURN QUERY SELECT i.received_at, i.event->>'text', d.draft_kind, d.draft_text
  FROM private.gtr_waha_support_conversations c
  JOIN private.gtr_waha_event_inbox i ON i.account_id = c.account_id
    AND i.event->>'sender' = c.sender AND i.event->>'kind' = 'inbound'
  LEFT JOIN private.gtr_waha_support_drafts d
    ON (d.session, d.account_id, d.generation, d.event_key) = (i.session, i.account_id, i.generation, i.event_key)
  WHERE c.id = p_conversation_id
  ORDER BY i.received_at DESC, i.event_key DESC
  LIMIT least(greatest(coalesce(p_limit, 50), 1), 100);
END;
$$;
REVOKE ALL ON FUNCTION public.list_gtr_waha_support_messages(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_gtr_waha_support_messages(uuid, integer) TO authenticated;

CREATE FUNCTION public.set_gtr_waha_support_ownership(
  p_conversation_id uuid, p_expected_version bigint, p_take_over boolean
) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := private.require_gtr_waha_chat_staff();
  assignment uuid;
  new_version bigint;
BEGIN
  IF p_take_over IS NULL THEN RETURN NULL; END IF;
  assignment := CASE WHEN p_take_over THEN actor END;
  UPDATE private.gtr_waha_support_conversations c
  SET assigned_to = assignment, ownership_version = c.ownership_version + 1
  WHERE c.id = p_conversation_id AND c.ownership_version = p_expected_version
    AND c.assigned_to IS DISTINCT FROM assignment
    AND (c.assigned_to IS NULL OR c.assigned_to = actor
      OR public.has_staff_role(ARRAY['admin']::public.staff_role[]))
  RETURNING c.ownership_version INTO new_version;

  IF new_version IS NULL THEN RETURN NULL; END IF;
  INSERT INTO private.gtr_waha_support_ownership_events (
    conversation_id, ownership_version, actor_id, assigned_to
  ) VALUES (p_conversation_id, new_version, actor, assignment);
  RETURN new_version;
END;
$$;
REVOKE ALL ON FUNCTION public.set_gtr_waha_support_ownership(uuid, bigint, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_gtr_waha_support_ownership(uuid, bigint, boolean) TO authenticated;

-- Lock the same conversation row as a takeover. The existing draft RPC
-- classifies a suppressed insert as a held result through its conflict path.
CREATE FUNCTION private.guard_gtr_waha_support_draft_ownership() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE owner uuid;
BEGIN
  SELECT c.assigned_to INTO owner
  FROM private.gtr_waha_event_inbox i
  JOIN private.gtr_waha_support_conversations c ON c.account_id = i.account_id AND c.sender = i.event->>'sender'
  WHERE (i.session, i.account_id, i.generation, i.event_key) = (NEW.session, NEW.account_id, NEW.generation, NEW.event_key)
    AND i.event->>'kind' = 'inbound'
  FOR SHARE OF c;
  IF NOT FOUND OR owner IS NOT NULL THEN RETURN NULL; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.guard_gtr_waha_support_draft_ownership() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER guard_gtr_waha_support_draft_ownership
BEFORE INSERT ON private.gtr_waha_support_drafts
FOR EACH ROW EXECUTE FUNCTION private.guard_gtr_waha_support_draft_ownership();

CREATE OR REPLACE FUNCTION public.next_gtr_waha_support_event(p_session text, p_account_id text, p_generation bigint)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT i.event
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
NOTIFY pgrst, 'reload schema';
