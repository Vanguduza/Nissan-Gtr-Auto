-- First-party response history: cohorts of threads opened in the last 7/30 days.
-- The first customer message and first staff reply at or after it determine
-- coverage and median response time; unanswered threads are not zero seconds.
-- Existing current-queue and WhatsApp projections remain unchanged.
CREATE INDEX IF NOT EXISTS chat_threads_created_at_idx ON public.chat_threads(created_at);

CREATE OR REPLACE FUNCTION public.get_gtr_customer_service_health(p_include_whatsapp boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid:=private.require_gtr_waha_chat_staff();
 v_checked timestamptz:=now();
 v_start timestamptz:=now()-interval '24 hours';
 v_first jsonb;
 v_history jsonb;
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

 -- Read recognized message kinds only; never expose text, identifiers or
 -- provider delivery outcomes. Freeze both cohorts at the same checked time.
 WITH visible AS MATERIALIZED (
   SELECT t.id,t.created_at
   FROM public.chat_threads t
   WHERE t.created_at>=v_checked-interval '720 hours' AND t.created_at<=v_checked
     AND coalesce(public._can_select_chat_thread(t),false)
 ), first_customer AS (
   SELECT t.id,t.created_at,
     (SELECT min(m.created_at) FROM public.chat_messages m WHERE m.thread_id=t.id
       AND m.sender_kind='customer' AND m.created_at>=t.created_at AND m.created_at<=v_checked) customer_at
   FROM visible t
 ), first_reply AS MATERIALIZED (
   SELECT t.created_at,t.customer_at,
     (SELECT min(m.created_at) FROM public.chat_messages m WHERE m.thread_id=t.id
       AND m.sender_kind='staff' AND m.created_at>=t.customer_at AND m.created_at<=v_checked) staff_at
   FROM first_customer t
 ), cohort AS (
   SELECT w.name,
     count(r.created_at) opened_threads,
     count(r.customer_at) customer_threads,
     count(r.staff_at) replied_threads,
     round(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM r.staff_at-r.customer_at)))::bigint median_reply_seconds
   FROM (VALUES ('seven_days',interval '168 hours'),('thirty_days',interval '720 hours')) w(name,duration)
   LEFT JOIN first_reply r ON r.created_at>=v_checked-w.duration
   GROUP BY w.name
 )
 SELECT jsonb_object_agg(name,jsonb_build_object(
   'opened_threads',opened_threads,'customer_threads',customer_threads,
   'replied_threads',replied_threads,'median_reply_seconds',median_reply_seconds
 )) INTO v_history FROM cohort;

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
   'first_party',v_first,'first_response_history',v_history,'whatsapp',v_whatsapp);
END;
$$;
REVOKE ALL ON FUNCTION public.get_gtr_customer_service_health(boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_gtr_customer_service_health(boolean) TO authenticated;
NOTIFY pgrst,'reload schema';
