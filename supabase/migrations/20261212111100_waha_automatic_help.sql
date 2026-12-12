-- The first automatic workflow is a fixed response to an explicit help
-- request from the exact active verified contact. It starts disabled.
CREATE TABLE private.gtr_waha_auto_help_policy (
  session text NOT NULL,
  account_id text NOT NULL,
  generation bigint NOT NULL,
  enabled boolean NOT NULL,
  epoch bigint NOT NULL CHECK (epoch > 0),
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(session,account_id,generation),
  FOREIGN KEY(session,account_id,generation) REFERENCES private.gtr_waha_account_binding(session,account_id,generation)
);
ALTER TABLE private.gtr_waha_auto_help_policy ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_waha_auto_help_policy FROM PUBLIC,anon,authenticated,service_role;

ALTER TABLE private.gtr_waha_support_approvals
  ALTER COLUMN approved_by DROP NOT NULL,
  ADD COLUMN authority text NOT NULL DEFAULT 'staff' CHECK (authority IN ('staff','automatic_help')),
  ADD COLUMN policy_epoch bigint,
  ADD CHECK ((authority='staff')=(approved_by IS NOT NULL)),
  ADD CHECK ((authority='staff')=(policy_epoch IS NULL));

CREATE FUNCTION public.set_gtr_waha_automatic_help(p_enabled boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=private.require_gtr_waha_chat_staff();
  binding private.gtr_waha_account_binding%ROWTYPE;
BEGIN
  IF NOT coalesce(public.has_staff_role(ARRAY['admin']::public.staff_role[]),false)
  THEN RAISE EXCEPTION 'Staff administrator required' USING ERRCODE='42501'; END IF;
  IF p_enabled IS NULL THEN RETURN false; END IF;
  SELECT b.* INTO binding FROM private.gtr_waha_account_binding b
  WHERE b.enabled AND (SELECT count(*) FROM private.gtr_waha_account_binding WHERE enabled)=1;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO private.gtr_waha_auto_help_policy AS policy(session,account_id,generation,enabled,epoch,updated_by)
  VALUES(binding.session,binding.account_id,binding.generation,p_enabled,1,actor)
  ON CONFLICT (session,account_id,generation) DO UPDATE SET
    enabled=excluded.enabled,epoch=policy.epoch+1,updated_by=actor,updated_at=clock_timestamp()
  WHERE policy.enabled IS DISTINCT FROM excluded.enabled;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.set_gtr_waha_automatic_help(boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.set_gtr_waha_automatic_help(boolean) TO authenticated;

CREATE FUNCTION public.queue_gtr_waha_automatic_help(
  p_session text,p_account_id text,p_generation bigint,p_event_key text,p_ownership_version bigint
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c private.gtr_waha_support_conversations%ROWTYPE;
  linked private.gtr_waha_customer_links%ROWTYPE;
  selected record;
  active_epoch bigint;
  request_at timestamptz;
  intent uuid;
  help_text constant text := 'Tell us what part you need, for example: Do you have an oil filter? For fitment advice or order enquiries, ask for a team member.';
BEGIN
  SELECT d.id,e.event,e.account_id INTO selected
  FROM private.gtr_waha_support_drafts d
  JOIN private.gtr_waha_event_inbox e USING (session,account_id,generation,event_key)
  JOIN private.gtr_waha_account_binding b USING (session,account_id,generation)
  WHERE (d.session,d.account_id,d.generation,d.event_key)=(p_session,p_account_id,p_generation,p_event_key)
    AND b.enabled AND d.draft_kind='help' AND e.event->>'kind'='inbound'
    AND e.event->>'text' ~* '^[[:space:]]*(help|menu|hi|hello)[[:space:]]*$'
    AND NOT (e.event ? 'attachment') AND e.event ? 'sentAt'
    AND NOT EXISTS (SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=b.account_id);
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT t.* INTO c FROM private.gtr_waha_support_conversations t
  WHERE t.account_id=selected.account_id AND t.sender=selected.event->>'sender' FOR UPDATE;
  IF NOT FOUND OR c.assigned_to IS NOT NULL OR c.ownership_version IS DISTINCT FROM p_ownership_version THEN RETURN NULL; END IF;

  SELECT p.epoch INTO active_epoch FROM private.gtr_waha_auto_help_policy p
  WHERE (p.session,p.account_id,p.generation)=(p_session,p_account_id,p_generation)
    AND p.enabled FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT l.* INTO linked FROM private.gtr_waha_customer_links l
  WHERE (l.session,l.account_id,l.generation,l.sender)=(p_session,p_account_id,p_generation,c.sender)
    AND l.revoked_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  request_at:=to_timestamp((selected.event->>'sentAt')::bigint);
  IF request_at<=linked.linked_at OR request_at>now()
    OR request_at+interval '24 hours'<=now() THEN RETURN NULL; END IF;

  SELECT q.id INTO intent
  FROM private.gtr_waha_support_reply_intents q
  JOIN private.gtr_waha_support_approvals a ON a.draft_id=q.draft_id
  WHERE q.draft_id=selected.id AND a.authority='automatic_help' AND a.policy_epoch=active_epoch;
  IF FOUND THEN RETURN intent; END IF;

  IF EXISTS (
    SELECT 1 FROM private.gtr_waha_support_reply_intents q
    JOIN private.gtr_waha_support_approvals a ON a.draft_id=q.draft_id
    WHERE q.customer_link_id=linked.id AND q.queued_at>now()-interval '5 minutes'
      AND a.authority='automatic_help'
  ) THEN RETURN NULL; END IF;

  INSERT INTO private.gtr_waha_support_approvals(
    draft_id,conversation_id,ownership_version,approved_text,authority,policy_epoch
  ) VALUES (selected.id,c.id,c.ownership_version,help_text,'automatic_help',active_epoch)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN NULL; END IF;

  INSERT INTO private.gtr_waha_support_reply_intents(draft_id,customer_link_id,expires_at)
  VALUES(selected.id,linked.id,request_at+interval '24 hours') RETURNING id INTO intent;
  RETURN intent;
END;
$$;
REVOKE ALL ON FUNCTION public.queue_gtr_waha_automatic_help(text,text,bigint,text,bigint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.queue_gtr_waha_automatic_help(text,text,bigint,text,bigint) TO service_role;
