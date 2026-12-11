-- Keep the inbound-only projection for older clients. The conversation view
-- includes only staff replies with an unambiguously accepted provider ID.
CREATE INDEX gtr_waha_customer_submitted_reply_history
  ON private.gtr_waha_support_reply_intents (customer_link_id,completed_at DESC,id)
  WHERE outcome='submitted';

CREATE FUNCTION public.list_my_gtr_waha_conversation(p_limit integer DEFAULT 25)
RETURNS TABLE (occurred_at timestamptz, direction text, message_text text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=private.verified_gtr_waha_link_customer();
  row_limit integer:=least(greatest(coalesce(p_limit,25),1),50);
BEGIN
  IF actor IS NULL THEN RETURN; END IF;
  RETURN QUERY
  WITH active_link AS (
    SELECT l.* FROM private.gtr_waha_customer_links l
    JOIN private.gtr_waha_account_binding b USING (session,account_id,generation)
    WHERE l.customer_user_id=actor AND l.revoked_at IS NULL AND b.enabled
  ), incoming AS (
    SELECT e.received_at AS observed,'customer'::text AS author,e.event->>'text' AS body,e.event_key AS tie_breaker
    FROM active_link l
    JOIN private.gtr_waha_event_inbox e USING (session,account_id,generation)
    WHERE e.event->>'kind'='inbound' AND e.event->>'sender'=l.sender
      AND e.received_at>=l.linked_at AND e.event ? 'sentAt'
      AND CASE WHEN jsonb_typeof(e.event->'sentAt')='number' AND e.event->>'sentAt' ~ '^[1-4][0-9]{9}$'
        THEN (e.event->>'sentAt')::bigint>extract(epoch FROM l.linked_at) ELSE false END
    ORDER BY e.received_at DESC,e.event_key DESC LIMIT row_limit
  ), outgoing AS (
    SELECT q.completed_at AS observed,'support'::text AS author,a.approved_text AS body,q.id::text AS tie_breaker
    FROM active_link l
    JOIN private.gtr_waha_support_reply_intents q ON q.customer_link_id=l.id
    JOIN private.gtr_waha_support_approvals a ON a.draft_id=q.draft_id
    WHERE q.outcome='submitted' AND q.provider_message_id IS NOT NULL AND q.completed_at>=l.linked_at
    ORDER BY q.completed_at DESC,q.id DESC LIMIT row_limit
  )
  SELECT combined.observed, combined.author, combined.body
  FROM (SELECT * FROM incoming UNION ALL SELECT * FROM outgoing) combined
  ORDER BY combined.observed DESC,combined.author,combined.tie_breaker DESC LIMIT row_limit;
END;
$$;
REVOKE ALL ON FUNCTION public.list_my_gtr_waha_conversation(integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.list_my_gtr_waha_conversation(integer) TO authenticated;

NOTIFY pgrst,'reload schema';
