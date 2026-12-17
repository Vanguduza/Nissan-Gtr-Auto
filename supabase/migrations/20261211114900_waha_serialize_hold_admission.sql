-- Order the hold projection and both outbound admissions on the lock already
-- used by the receipt worker. The lock key stays the same across generations.
-- Provider events after admission cannot retract an in-flight network request.
CREATE OR REPLACE FUNCTION private.project_gtr_waha_event() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v_stage smallint;
BEGIN
  IF NEW.event->>'kind'='hold' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('gtr-waha-receipt:'||NEW.account_id,0));
    INSERT INTO private.gtr_waha_account_holds(account_id,first_held_at,source_session,source_generation,source_event_key)
      VALUES(NEW.account_id,NEW.received_at,NEW.session,NEW.generation,NEW.event_key) ON CONFLICT DO NOTHING;
  ELSIF NEW.event->>'kind'='ack' THEN
    v_stage:=CASE NEW.event->>'stage' WHEN 'provider_accepted' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 END;
    INSERT INTO private.gtr_waha_ack_state(session,account_id,generation,provider_message_id,stage,advanced_at)
      VALUES(NEW.session,NEW.account_id,NEW.generation,NEW.event->>'messageId',v_stage,NEW.received_at)
      ON CONFLICT(session,account_id,generation,provider_message_id) DO UPDATE
      SET stage=EXCLUDED.stage,advanced_at=EXCLUDED.advanced_at
      WHERE private.gtr_waha_ack_state.stage<EXCLUDED.stage;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.admit_gtr_waha_support_reply(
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
  PERFORM pg_advisory_xact_lock(hashtextextended('gtr-waha-receipt:'||p_account_id,0));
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
