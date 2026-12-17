-- Staff aggregate diagnostics for reply dispatch, without customer identifiers.
CREATE INDEX gtr_waha_reply_pending_queue
  ON private.gtr_waha_support_reply_intents (queued_at,id)
  WHERE admission_token IS NULL;
CREATE INDEX gtr_waha_reply_overdue_admission
  ON private.gtr_waha_support_reply_intents (admitted_at)
  WHERE admitted_at IS NOT NULL AND completed_at IS NULL;

CREATE FUNCTION public.get_gtr_waha_staff_reply_health()
RETURNS TABLE (ready bigint, overdue bigint, uncertain bigint)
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
    (SELECT count(*) FROM private.gtr_waha_support_reply_intents q WHERE q.outcome='uncertain');
END;
$$;
REVOKE ALL ON FUNCTION public.get_gtr_waha_staff_reply_health() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_gtr_waha_staff_reply_health() TO authenticated;

NOTIFY pgrst, 'reload schema';
