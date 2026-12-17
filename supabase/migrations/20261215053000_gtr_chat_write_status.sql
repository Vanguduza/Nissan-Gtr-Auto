-- A client with an uncertain response can recover the exact committed write
-- without resending text. No body, peer ID, or request history is exposed.
CREATE FUNCTION public.get_gtr_chat_write_status(p_thread_id uuid,p_request_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT m.id
 FROM private.gtr_chat_write_requests r
 JOIN public.chat_messages m ON m.id=r.message_id
 JOIN public.chat_threads t ON t.id=m.thread_id
 WHERE auth.role()='authenticated' AND auth.uid() IS NOT NULL
   AND coalesce(auth.jwt()->>'is_anonymous','false')<>'true'
   AND r.actor=auth.uid() AND r.request_id=p_request_id
   AND m.sender_user_id=auth.uid() AND m.thread_id=p_thread_id
   AND coalesce(public._can_select_chat_thread(t),false)
   AND coalesce((t.customer_user_id=auth.uid() AND NOT public.is_staff())
     OR public.has_staff_role(public._chat_staff_roles()),false)
$$;
REVOKE ALL ON FUNCTION public.get_gtr_chat_write_status(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_gtr_chat_write_status(uuid,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
