-- Resolve the latest submitted staff reply for an exact, currently linked contact.
-- Return a single public product identifier, with no customer identity or message text.
CREATE FUNCTION public.find_gtr_waha_catalogue_follow_up(
  p_session text, p_account_id text, p_generation bigint,
  p_event_key text, p_ownership_version bigint
) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT latest.product_ids[1]
  FROM private.gtr_waha_event_inbox i
  JOIN private.gtr_waha_account_binding b ON
    (b.session,b.account_id,b.generation)=(i.session,i.account_id,i.generation)
  JOIN private.gtr_waha_support_conversations c ON
    c.account_id=i.account_id AND c.sender=i.event->>'sender'
  JOIN private.gtr_waha_customer_links l ON
    (l.session,l.account_id,l.generation,l.sender)=(i.session,i.account_id,i.generation,c.sender)
    AND l.revoked_at IS NULL
  CROSS JOIN LATERAL (
    SELECT d.draft_kind,d.product_ids,d.draft_text,a.approved_text,q.outcome,q.provider_message_id,q.completed_at
    FROM private.gtr_waha_support_reply_intents q
    JOIN private.gtr_waha_support_approvals a ON a.draft_id=q.draft_id
    JOIN private.gtr_waha_support_drafts d ON d.id=a.draft_id
    WHERE q.customer_link_id=l.id AND a.conversation_id=c.id
      AND (d.session,d.account_id,d.generation)=(i.session,i.account_id,i.generation)
      AND q.completed_at > greatest(l.linked_at,i.received_at-interval '24 hours')
      AND q.completed_at < CASE WHEN i.event->>'sentAt' ~ '^[0-9]{1,10}$' THEN to_timestamp((i.event->>'sentAt')::bigint) END
    ORDER BY q.completed_at DESC,q.id DESC LIMIT 1
  ) latest
  WHERE auth.role()='service_role'
    AND (i.session,i.account_id,i.generation,i.event_key)=(p_session,p_account_id,p_generation,p_event_key)
    AND i.event->>'kind'='inbound'
    AND CASE WHEN i.event->>'sentAt' ~ '^[0-9]{1,10}$' THEN to_timestamp((i.event->>'sentAt')::bigint) END <= now()
    AND i.received_at > now()-interval '24 hours'
    AND b.enabled AND c.assigned_to IS NULL AND c.ownership_version=p_ownership_version
    AND NOT EXISTS (SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=i.account_id)
    AND NOT EXISTS (
      SELECT 1 FROM private.gtr_waha_event_inbox newer
      WHERE (newer.session,newer.account_id,newer.generation)=(i.session,i.account_id,i.generation)
        AND newer.event_key<>i.event_key AND newer.event->>'kind'='inbound'
        AND newer.event->>'sender'=c.sender
        AND newer.received_at BETWEEN latest.completed_at AND i.received_at
    )
    AND latest.outcome='submitted' AND latest.provider_message_id IS NOT NULL
    AND latest.draft_kind='catalog' AND cardinality(latest.product_ids)=1
    AND latest.approved_text=latest.draft_text;
$$;
REVOKE ALL ON FUNCTION public.find_gtr_waha_catalogue_follow_up(text,text,bigint,text,bigint)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.find_gtr_waha_catalogue_follow_up(text,text,bigint,text,bigint)
  TO service_role;
NOTIFY pgrst, 'reload schema';
