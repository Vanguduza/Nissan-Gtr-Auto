-- Resolve first-party support context only through an active customer-owned
-- link and the same access rules as the ordinary staff chat inbox.
CREATE FUNCTION public.list_gtr_waha_linked_staff_threads(p_conversation_id uuid)
RETURNS TABLE (thread_id uuid, topic text, thread_status text, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=private.require_gtr_waha_chat_staff();
BEGIN
  RETURN QUERY SELECT t.id,t.subject,t.status::text,coalesce(t.last_message_at,t.created_at)
  FROM private.gtr_waha_support_conversations c
  JOIN private.gtr_waha_customer_links l ON l.account_id=c.account_id AND l.sender=c.sender AND l.revoked_at IS NULL
  JOIN private.gtr_waha_account_binding b ON (b.session,b.account_id,b.generation)=(l.session,l.account_id,l.generation)
  JOIN public.chat_threads t ON t.customer_user_id=l.customer_user_id
  WHERE c.id=p_conversation_id AND c.assigned_to=actor AND b.enabled
    AND public._can_select_chat_thread(t)
  ORDER BY coalesce(t.last_message_at,t.created_at) DESC,t.id
  LIMIT 10;
END;
$$;
REVOKE ALL ON FUNCTION public.list_gtr_waha_linked_staff_threads(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.list_gtr_waha_linked_staff_threads(uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
