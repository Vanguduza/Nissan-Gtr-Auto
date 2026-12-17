-- Preview one approved intent for a transport health check. The preview confers
-- no authority to submit. Admission repeats all mutable eligibility checks.
CREATE FUNCTION public.next_gtr_waha_support_reply(
  p_session text, p_account_id text, p_generation bigint
) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object('id',q.id,'recipient',l.sender,'text',a.approved_text)
  FROM private.gtr_waha_support_reply_intents q
  JOIN private.gtr_waha_support_approvals a ON a.draft_id=q.draft_id
  JOIN private.gtr_waha_support_conversations c ON c.id=a.conversation_id
    AND c.ownership_version=a.ownership_version AND c.assigned_to=a.approved_by
  JOIN private.gtr_waha_customer_links l ON l.id=q.customer_link_id AND l.revoked_at IS NULL
    AND l.account_id=c.account_id AND l.sender=c.sender
  JOIN private.gtr_waha_account_binding b ON (b.session,b.account_id,b.generation)=(l.session,l.account_id,l.generation)
    AND b.enabled
  WHERE (l.session,l.account_id,l.generation)=(p_session,p_account_id,p_generation)
    AND q.expires_at>now() AND q.admission_token IS NULL
    AND NOT EXISTS (SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=l.account_id)
  ORDER BY q.queued_at,q.id LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.next_gtr_waha_support_reply(text,text,bigint) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.next_gtr_waha_support_reply(text,text,bigint) TO service_role;

NOTIFY pgrst, 'reload schema';
