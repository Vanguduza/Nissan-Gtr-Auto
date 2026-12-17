-- Staff-visible service health, with separate channel units and time windows.
-- No conversation IDs, message content, account identifiers, or model calls.
CREATE FUNCTION public.get_gtr_customer_service_health(p_include_whatsapp boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid:=private.require_gtr_waha_chat_staff();
 v_checked timestamptz:=now();
 v_start timestamptz:=now()-interval '24 hours';
 v_first jsonb;
 v_whatsapp jsonb;
BEGIN
 WITH visible AS MATERIALIZED (
   SELECT t.id,t.status,t.assigned_to,t.created_at,t.closed_at
   FROM public.chat_threads t
   WHERE (t.status IN ('open','assigned') OR t.created_at>=v_start OR t.closed_at>=v_start)
     AND coalesce(public._can_select_chat_thread(t),false)
 ), active AS (
   SELECT t.id,
     (SELECT max(m.created_at) FROM public.chat_messages m WHERE m.thread_id=t.id AND m.sender_kind='customer') AS customer_at,
     (SELECT max(m.created_at) FROM public.chat_messages m WHERE m.thread_id=t.id AND m.sender_kind='staff') AS staff_at
   FROM visible t WHERE t.status IN ('open','assigned')
 )
 SELECT jsonb_build_object(
   'active_threads',count(*) FILTER(WHERE t.status IN ('open','assigned')),
   'unassigned_threads',count(*) FILTER(WHERE t.status IN ('open','assigned') AND t.assigned_to IS NULL),
   'assigned_to_me',count(*) FILTER(WHERE t.status IN ('open','assigned') AND t.assigned_to=v_actor),
   'opened_24h',count(*) FILTER(WHERE t.created_at>=v_start),
   'closed_24h',count(*) FILTER(WHERE t.status='closed' AND t.closed_at>=v_start),
   'awaiting_staff_reply',(SELECT count(*) FROM active a WHERE a.customer_at IS NOT NULL
     AND (a.staff_at IS NULL OR a.customer_at>a.staff_at))
 ) INTO v_first FROM visible t;

 IF coalesce(p_include_whatsapp,false) THEN
   SELECT jsonb_build_object('configured_accounts',q.enabled_accounts,'held_accounts',q.held_accounts,
    'inbound_messages_24h',q.recent_inbound,'awaiting_draft_24h',q.awaiting_draft,
    'ready_replies',r.ready,'overdue_replies',r.overdue,'uncertain_replies',r.uncertain,
    'uncertain_receipts',q.uncertain_receipts,'expired_receipt_claims',q.expired_pre_admission,
    'overdue_receipt_submissions',q.overdue_admitted)
   INTO v_whatsapp FROM public.get_gtr_waha_staff_queue_health() q
   CROSS JOIN public.get_gtr_waha_staff_reply_health() r;
 END IF;
 RETURN jsonb_build_object('checked_at',v_checked,'window_start',v_start,
   'first_party',v_first,'whatsapp',v_whatsapp);
END;
$$;
REVOKE ALL ON FUNCTION public.get_gtr_customer_service_health(boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_gtr_customer_service_health(boolean) TO authenticated;
NOTIFY pgrst,'reload schema';
