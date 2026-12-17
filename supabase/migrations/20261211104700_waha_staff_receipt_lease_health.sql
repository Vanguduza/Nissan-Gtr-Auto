-- Surface interrupted workers without disclosing conversation or account identifiers.
DROP FUNCTION public.get_gtr_waha_staff_queue_health();

CREATE FUNCTION public.get_gtr_waha_staff_queue_health()
RETURNS TABLE (
  enabled_accounts bigint, held_accounts bigint, recent_inbound bigint,
  awaiting_draft bigint, submitted_receipts bigint, uncertain_receipts bigint,
  expired_pre_admission bigint, overdue_admitted bigint
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.require_gtr_waha_chat_staff();
  RETURN QUERY
  WITH bindings AS (
    SELECT b.session, b.account_id, b.generation, h.account_id IS NOT NULL AS held
    FROM private.gtr_waha_account_binding b
    LEFT JOIN private.gtr_waha_account_holds h ON h.account_id=b.account_id
    WHERE b.enabled
  ), activity AS (
    SELECT count(*) AS inbound,
      count(*) FILTER (WHERE d.event_key IS NULL AND c.assigned_to IS NULL AND NOT b.held) AS pending
    FROM bindings b
    JOIN private.gtr_waha_event_inbox e ON (e.session,e.account_id,e.generation)=(b.session,b.account_id,b.generation)
    JOIN private.gtr_waha_support_conversations c ON c.account_id=e.account_id AND c.sender=e.event->>'sender'
    LEFT JOIN private.gtr_waha_support_drafts d
      ON (d.session,d.account_id,d.generation,d.event_key)=(e.session,e.account_id,e.generation,e.event_key)
    WHERE e.event->>'kind'='inbound' AND e.received_at >= now()-interval '24 hours'
  ), receipts AS (
    SELECT count(*) FILTER (WHERE r.state='submitted' AND o.sent_at >= now()-interval '24 hours') AS submitted,
      count(*) FILTER (WHERE r.state='uncertain') AS uncertain,
      count(*) FILTER (WHERE r.state='claimed' AND r.admitted_at IS NULL
        AND r.claim_at < now()-interval '2 minutes') AS expired_before_admission,
      count(*) FILTER (WHERE r.state='admitted'
        AND r.admitted_at < now()-interval '2 minutes') AS awaiting_outcome
    FROM private.gtr_waha_receipt_routes r
    JOIN public.customer_receipt_outbox o ON o.id=r.outbox_id
    WHERE r.state IN ('uncertain','claimed','admitted') OR (r.state='submitted' AND o.sent_at >= now()-interval '24 hours')
  )
  SELECT (SELECT count(*) FROM bindings), (SELECT count(*) FROM bindings WHERE held),
    activity.inbound, activity.pending, receipts.submitted, receipts.uncertain,
    receipts.expired_before_admission, receipts.awaiting_outcome
  FROM activity CROSS JOIN receipts;
END;
$$;
REVOKE ALL ON FUNCTION public.get_gtr_waha_staff_queue_health() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_gtr_waha_staff_queue_health() TO authenticated;
NOTIFY pgrst, 'reload schema';
