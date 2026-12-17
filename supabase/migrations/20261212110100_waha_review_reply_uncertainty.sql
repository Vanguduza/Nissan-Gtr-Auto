-- Operator review records independent evidence while preserving the original
-- provider outcome and single-use admission token.
CREATE TABLE private.gtr_waha_support_reply_reviews (
  intent_id uuid PRIMARY KEY REFERENCES private.gtr_waha_support_reply_intents(id),
  reviewed_by uuid NOT NULL,
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  evidence_ref text NOT NULL CHECK (evidence_ref ~ '^evidence:[A-Za-z0-9_.-]{8,80}$')
);
ALTER TABLE private.gtr_waha_support_reply_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_waha_support_reply_reviews FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.review_gtr_waha_reply_uncertainty(p_draft_id uuid, p_evidence_ref text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=private.require_gtr_waha_chat_staff(); intent uuid;
BEGIN
  IF NOT coalesce(public.has_staff_role(ARRAY['admin']::public.staff_role[]),false) THEN
    RAISE EXCEPTION 'Staff administrator required' USING ERRCODE='42501';
  END IF;
  IF p_evidence_ref IS NULL OR p_evidence_ref !~ '^evidence:[A-Za-z0-9_.-]{8,80}$' THEN
    RAISE EXCEPTION 'An evidence reference is required' USING ERRCODE='22023';
  END IF;

  SELECT q.id INTO intent FROM private.gtr_waha_support_reply_intents q
  WHERE q.draft_id=p_draft_id AND q.outcome='uncertain' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO private.gtr_waha_support_reply_reviews(intent_id,reviewed_by,evidence_ref)
  VALUES (intent,actor,p_evidence_ref) ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN true; END IF;

  RETURN EXISTS (
    SELECT 1 FROM private.gtr_waha_support_reply_reviews r
    WHERE r.intent_id=intent AND r.reviewed_by=actor AND r.evidence_ref=p_evidence_ref
  );
END;
$$;
REVOKE ALL ON FUNCTION public.review_gtr_waha_reply_uncertainty(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_gtr_waha_reply_uncertainty(uuid,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.list_gtr_waha_support_messages(p_conversation_id uuid, p_limit integer DEFAULT 50)
RETURNS TABLE (received_at timestamptz, message_text text, draft_kind text, draft_text text, product_ids uuid[],
  draft_id uuid, approved_text text, approved_at timestamptz, reply_status text)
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
      WHEN l.revoked_at IS NOT NULL OR NOT b.enabled OR h.account_id IS NOT NULL
        OR c.ownership_version<>r.ownership_version OR c.assigned_to IS DISTINCT FROM r.approved_by THEN 'held'
      ELSE 'queued'
    END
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

DROP FUNCTION public.get_gtr_waha_staff_reply_health();
CREATE FUNCTION public.get_gtr_waha_staff_reply_health()
RETURNS TABLE (ready bigint, overdue bigint, uncertain bigint, reviewed_uncertain bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM private.require_gtr_waha_chat_staff();
  RETURN QUERY SELECT
    (SELECT count(*)
     FROM private.gtr_waha_support_reply_intents q
     JOIN private.gtr_waha_support_approvals a ON a.draft_id=q.draft_id
     JOIN private.gtr_waha_support_conversations c ON c.id=a.conversation_id
       AND c.assigned_to=a.approved_by AND c.ownership_version=a.ownership_version
     JOIN private.gtr_waha_customer_links l ON l.id=q.customer_link_id AND l.revoked_at IS NULL
       AND l.account_id=c.account_id AND l.sender=c.sender
     JOIN private.gtr_waha_account_binding b
       ON (b.session,b.account_id,b.generation)=(l.session,l.account_id,l.generation) AND b.enabled
     WHERE q.admission_token IS NULL AND q.expires_at>now()
       AND NOT EXISTS (SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=l.account_id)),
    (SELECT count(*) FROM private.gtr_waha_support_reply_intents q
     WHERE q.admitted_at<now()-interval '2 minutes' AND q.completed_at IS NULL),
    (SELECT count(*) FROM private.gtr_waha_support_reply_intents q WHERE q.outcome='uncertain'
      AND NOT EXISTS (SELECT 1 FROM private.gtr_waha_support_reply_reviews x WHERE x.intent_id=q.id)),
    (SELECT count(*) FROM private.gtr_waha_support_reply_intents q
     JOIN private.gtr_waha_support_reply_reviews x ON x.intent_id=q.id WHERE q.outcome='uncertain');
END;
$$;

REVOKE ALL ON FUNCTION public.get_gtr_waha_staff_reply_health() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_gtr_waha_staff_reply_health() TO authenticated;
NOTIFY pgrst,'reload schema';
