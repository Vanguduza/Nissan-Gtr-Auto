-- Automatic help shares the single-use WAHA delivery queue and checks current policy at admission.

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
  IF approved.authority='automatic_help' THEN
    PERFORM 1 FROM private.gtr_waha_auto_help_policy p
    WHERE (p.session,p.account_id,p.generation)=(p_session,p_account_id,p_generation)
      AND p.enabled AND p.epoch=approved.policy_epoch FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;

  UPDATE private.gtr_waha_support_reply_intents q
  SET admission_token=gen_random_uuid(), admitted_at=clock_timestamp()
  WHERE q.id=p_intent_id AND q.admission_token IS NULL AND q.expires_at>clock_timestamp()
  RETURNING q.admission_token INTO issued;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('token',issued,'recipient',recipient,'text',approved.approved_text);
END;
$$;

CREATE OR REPLACE FUNCTION public.next_gtr_waha_support_reply(
  p_session text, p_account_id text, p_generation bigint
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('id',q.id,'recipient',l.sender,'text',a.approved_text)
  FROM private.gtr_waha_support_reply_intents q
  JOIN private.gtr_waha_support_approvals a ON a.draft_id=q.draft_id
  JOIN private.gtr_waha_support_conversations c ON c.id=a.conversation_id
    AND c.ownership_version=a.ownership_version AND c.assigned_to IS NOT DISTINCT FROM a.approved_by
  JOIN private.gtr_waha_customer_links l ON l.id=q.customer_link_id AND l.revoked_at IS NULL
    AND l.account_id=c.account_id AND l.sender=c.sender
  JOIN private.gtr_waha_account_binding b ON (b.session,b.account_id,b.generation)=(l.session,l.account_id,l.generation)
    AND b.enabled
  WHERE (l.session,l.account_id,l.generation)=(p_session,p_account_id,p_generation)
    AND (a.authority='staff' OR EXISTS (
        SELECT 1 FROM private.gtr_waha_auto_help_policy p
        WHERE (p.session,p.account_id,p.generation)=(l.session,l.account_id,l.generation)
          AND p.enabled AND p.epoch=a.policy_epoch
      ))
    AND q.expires_at>now() AND q.admission_token IS NULL
    AND NOT EXISTS (SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=l.account_id)
  ORDER BY q.queued_at,q.id LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.get_gtr_waha_staff_reply_health()
RETURNS TABLE (ready bigint, overdue bigint, uncertain bigint, reviewed_uncertain bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM private.require_gtr_waha_chat_staff();
  RETURN QUERY SELECT
    (SELECT count(*)
     FROM private.gtr_waha_support_reply_intents q
     JOIN private.gtr_waha_support_approvals a ON a.draft_id=q.draft_id
     JOIN private.gtr_waha_support_conversations c ON c.id=a.conversation_id
       AND c.assigned_to IS NOT DISTINCT FROM a.approved_by AND c.ownership_version=a.ownership_version
     JOIN private.gtr_waha_customer_links l ON l.id=q.customer_link_id AND l.revoked_at IS NULL
       AND l.account_id=c.account_id AND l.sender=c.sender
     JOIN private.gtr_waha_account_binding b
       ON (b.session,b.account_id,b.generation)=(l.session,l.account_id,l.generation) AND b.enabled
     WHERE (a.authority='staff' OR EXISTS (
        SELECT 1 FROM private.gtr_waha_auto_help_policy p
        WHERE (p.session,p.account_id,p.generation)=(l.session,l.account_id,l.generation)
          AND p.enabled AND p.epoch=a.policy_epoch
      )) AND q.admission_token IS NULL AND q.expires_at>now()
       AND NOT EXISTS (SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=l.account_id)),
    (SELECT count(*) FROM private.gtr_waha_support_reply_intents q
     WHERE q.admitted_at<now()-interval '2 minutes' AND q.completed_at IS NULL),
    (SELECT count(*) FROM private.gtr_waha_support_reply_intents q WHERE q.outcome='uncertain'
      AND NOT EXISTS (SELECT 1 FROM private.gtr_waha_support_reply_reviews x WHERE x.intent_id=q.id)),
    (SELECT count(*) FROM private.gtr_waha_support_reply_intents q
     JOIN private.gtr_waha_support_reply_reviews x ON x.intent_id=q.id WHERE q.outcome='uncertain');
END;
$$;

DROP FUNCTION public.list_gtr_waha_support_messages(uuid,integer);
CREATE FUNCTION public.list_gtr_waha_support_messages(p_conversation_id uuid, p_limit integer DEFAULT 50)
RETURNS TABLE (received_at timestamptz, message_text text, draft_kind text, draft_text text, product_ids uuid[],
  draft_id uuid, approved_text text, approved_at timestamptz, reply_status text, approval_authority text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.require_gtr_waha_chat_staff();
  RETURN QUERY SELECT i.received_at, i.event->>'text', d.draft_kind, d.draft_text, coalesce(d.product_ids,'{}'::uuid[]),
    d.id, r.approved_text, r.approved_at,
    CASE
      WHEN q.id IS NULL THEN NULL
      WHEN q.outcome='submitted' AND ack.stage=3 THEN 'read'
      WHEN q.outcome='submitted' AND ack.stage=2 THEN 'delivered'
      WHEN q.outcome='submitted' THEN 'submitted'
      WHEN q.outcome='uncertain' AND x.intent_id IS NOT NULL THEN 'reviewed'
      WHEN q.outcome='uncertain' THEN 'uncertain'
      WHEN q.admitted_at IS NOT NULL THEN 'admitted'
      WHEN q.expires_at<=now() THEN 'expired'
      WHEN r.authority='automatic_help' AND NOT EXISTS (
        SELECT 1 FROM private.gtr_waha_auto_help_policy p
        WHERE (p.session,p.account_id,p.generation)=(l.session,l.account_id,l.generation)
          AND p.enabled AND p.epoch=r.policy_epoch
      ) THEN 'held'
      WHEN l.revoked_at IS NOT NULL OR NOT b.enabled OR h.account_id IS NOT NULL
        OR c.ownership_version<>r.ownership_version OR c.assigned_to IS DISTINCT FROM r.approved_by THEN 'held'
      ELSE 'queued'
    END, r.authority
  FROM private.gtr_waha_support_conversations c
  JOIN private.gtr_waha_event_inbox i ON i.account_id = c.account_id
    AND i.event->>'sender' = c.sender AND i.event->>'kind' = 'inbound'
  LEFT JOIN private.gtr_waha_support_drafts d
    ON (d.session, d.account_id, d.generation, d.event_key) = (i.session, i.account_id, i.generation, i.event_key)
  LEFT JOIN private.gtr_waha_support_approvals r ON r.draft_id=d.id
  LEFT JOIN private.gtr_waha_support_reply_intents q ON q.draft_id=d.id
  LEFT JOIN private.gtr_waha_support_reply_reviews x ON x.intent_id=q.id
  LEFT JOIN private.gtr_waha_customer_links l ON l.id=q.customer_link_id
  LEFT JOIN private.gtr_waha_account_binding b ON (b.session,b.account_id,b.generation)=(l.session,l.account_id,l.generation)
  LEFT JOIN private.gtr_waha_account_holds h ON h.account_id=l.account_id
  LEFT JOIN private.gtr_waha_ack_state ack ON
    (ack.session,ack.account_id,ack.generation,ack.provider_message_id)=
    (l.session,l.account_id,l.generation,q.provider_message_id)
  WHERE c.id = p_conversation_id
  ORDER BY i.received_at DESC, i.event_key DESC
  LIMIT least(greatest(coalesce(p_limit, 50), 1), 100);
END;
$$;

REVOKE ALL ON FUNCTION public.list_gtr_waha_support_messages(uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.list_gtr_waha_support_messages(uuid,integer) TO authenticated;
CREATE OR REPLACE FUNCTION public.store_gtr_waha_support_draft(p_session text,p_account_id text,p_generation bigint,p_event_key text,p_kind text,p_text text,p_ownership_version bigint,p_product_ids uuid[],p_catalogue_outcome text) RETURNS text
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
  FOR UPDATE OF c;
  IF NOT FOUND THEN RETURN 'inactive'; END IF;
  IF conversation.assigned_to IS NOT NULL
    OR conversation.ownership_version IS DISTINCT FROM p_ownership_version THEN RETURN 'conflict'; END IF;
  IF p_product_ids IS NULL OR cardinality(p_product_ids) > 5
    OR EXISTS (SELECT 1 FROM unnest(p_product_ids) AS p(id) WHERE p.id IS NULL)
    OR (SELECT count(DISTINCT p.id) FROM unnest(p_product_ids) AS p(id)) <> cardinality(p_product_ids)
    OR (p_kind = 'catalog') <> (cardinality(p_product_ids) > 0) THEN RETURN 'invalid'; END IF;
  IF p_catalogue_outcome IS NOT NULL AND (p_kind<>'handoff' OR p_catalogue_outcome NOT IN ('no_public_match','lookup_unavailable')) THEN RETURN 'invalid'; END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(p_product_ids) AS p(id)
    WHERE NOT EXISTS (SELECT 1 FROM public.list_public_storefront_products(p_id=>p.id,p_limit=>1))
  ) THEN RETURN 'stale_evidence'; END IF;
  INSERT INTO private.gtr_waha_support_drafts(session,account_id,generation,event_key,draft_kind,draft_text,product_ids,catalogue_outcome)
    VALUES(p_session,p_account_id,p_generation,p_event_key,p_kind,p_text,p_product_ids,p_catalogue_outcome) ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN 'stored'; END IF;
  SELECT * INTO existing FROM private.gtr_waha_support_drafts d WHERE (d.session,d.account_id,d.generation,d.event_key)=(p_session,p_account_id,p_generation,p_event_key);
  IF existing.draft_kind IS NOT DISTINCT FROM p_kind AND existing.draft_text IS NOT DISTINCT FROM p_text AND existing.product_ids = p_product_ids AND existing.catalogue_outcome IS NOT DISTINCT FROM p_catalogue_outcome THEN RETURN 'duplicate'; END IF;
  RETURN 'conflict';
END $$;

-- Queue a permitted fixed help reply in the same transaction as its draft.
CREATE FUNCTION private.gtr_waha_enqueue_automatic_help() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE epoch bigint;
BEGIN
  SELECT c.ownership_version INTO epoch
  FROM private.gtr_waha_event_inbox e
  JOIN private.gtr_waha_support_conversations c ON c.account_id=e.account_id AND c.sender=e.event->>'sender'
  WHERE (e.session,e.account_id,e.generation,e.event_key)=(NEW.session,NEW.account_id,NEW.generation,NEW.event_key);
  IF FOUND THEN
    PERFORM public.queue_gtr_waha_automatic_help(NEW.session,NEW.account_id,NEW.generation,NEW.event_key,epoch);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.gtr_waha_enqueue_automatic_help() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER gtr_waha_enqueue_automatic_help
AFTER INSERT ON private.gtr_waha_support_drafts
FOR EACH ROW WHEN (NEW.draft_kind='help')
EXECUTE FUNCTION private.gtr_waha_enqueue_automatic_help();

CREATE FUNCTION public.get_gtr_waha_automatic_help() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM private.require_gtr_waha_chat_staff();
  RETURN EXISTS (
    SELECT 1 FROM private.gtr_waha_auto_help_policy p
    JOIN private.gtr_waha_account_binding b USING (session,account_id,generation)
    WHERE p.enabled AND b.enabled AND (SELECT count(*) FROM private.gtr_waha_account_binding WHERE enabled)=1
  );
END;
$$;
REVOKE ALL ON FUNCTION public.get_gtr_waha_automatic_help() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_gtr_waha_automatic_help() TO authenticated;

NOTIFY pgrst,'reload schema';
