DROP FUNCTION public.list_gtr_waha_support_messages(uuid,integer);

CREATE FUNCTION public.list_gtr_waha_support_messages(p_conversation_id uuid, p_limit integer DEFAULT 50)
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
REVOKE ALL ON FUNCTION public.list_gtr_waha_support_messages(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_gtr_waha_support_messages(uuid, integer) TO authenticated;

NOTIFY pgrst, 'reload schema';
