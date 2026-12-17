BEGIN;
DO $$
DECLARE
 customer uuid:='c0000000-0000-4000-8000-0000000000a1';
 peer uuid:='c0000000-0000-4000-8000-0000000000b2';
 staff uuid:='a0000000-0000-4000-8000-000000000001';
 thread uuid; other_thread uuid; first_message uuid; staff_message uuid;
 request uuid:=gen_random_uuid(); staff_request uuid:=gen_random_uuid();
 before_health jsonb; after_health jsonb; after_close_health jsonb; cohort text; historical_thread uuid:=gen_random_uuid();
BEGIN
 IF has_function_privilege('anon','public.post_gtr_chat_message(uuid,text,uuid)','EXECUTE')
 OR has_function_privilege('service_role','public.post_gtr_chat_message(uuid,text,uuid)','EXECUTE')
 OR NOT has_function_privilege('authenticated','public.post_gtr_chat_message(uuid,text,uuid)','EXECUTE')
 OR has_function_privilege('anon','public.get_gtr_chat_write_status(uuid,uuid)','EXECUTE')
 OR has_function_privilege('service_role','public.get_gtr_chat_write_status(uuid,uuid)','EXECUTE')
 OR NOT has_function_privilege('authenticated','public.get_gtr_chat_write_status(uuid,uuid)','EXECUTE')
 OR has_table_privilege('authenticated','private.gtr_chat_write_requests','SELECT')
 THEN RAISE EXCEPTION 'invalid chat write grants'; END IF;
 IF has_function_privilege('anon','public.get_gtr_customer_service_health(boolean)','EXECUTE')
 OR has_function_privilege('service_role','public.get_gtr_customer_service_health(boolean)','EXECUTE')
 OR NOT has_function_privilege('authenticated','public.get_gtr_customer_service_health(boolean)','EXECUTE')
 THEN RAISE EXCEPTION 'invalid service health grants'; END IF;
 PERFORM set_config('request.jwt.claim.sub',staff::text,true);
 PERFORM set_config('request.jwt.claim.role','authenticated',true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',staff,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 before_health:=public.get_gtr_customer_service_health(false);
 IF before_health->'whatsapp' IS DISTINCT FROM 'null'::jsonb THEN RAISE EXCEPTION 'disabled channel leaked'; END IF;
 RESET ROLE;
 PERFORM set_config('request.jwt.claim.sub',customer::text,true);
 PERFORM set_config('request.jwt.claim.role','authenticated',true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',customer,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 thread:=public.start_chat_thread('support','Idempotent fixture',NULL);
 other_thread:=public.start_chat_thread('support','Second fixture',NULL);
 first_message:=public.post_gtr_chat_message(thread,'Hello',request);
 BEGIN
  PERFORM public.get_gtr_customer_service_health(true);
  RAISE EXCEPTION 'customer acquired service metrics';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;

 IF first_message IS NULL OR public.post_gtr_chat_message(thread,' Hello ',request) IS DISTINCT FROM first_message
 OR public.post_gtr_chat_message(thread,'Different text',request) IS NOT NULL
 OR public.get_gtr_chat_write_status(thread,request) IS DISTINCT FROM first_message
 OR public.get_gtr_chat_write_status(other_thread,request) IS NOT NULL
 OR public.get_gtr_chat_write_status(thread,gen_random_uuid()) IS NOT NULL
 OR public.post_gtr_chat_message(other_thread,'Hello',request) IS NOT NULL
 OR public.post_gtr_chat_message(thread,'',gen_random_uuid()) IS NOT NULL
 OR public.post_gtr_chat_message(thread,repeat('x',4001),gen_random_uuid()) IS NOT NULL
 THEN RAISE EXCEPTION 'customer idempotence or validation failed'; END IF;
 IF (SELECT count(*) FROM public.chat_messages WHERE thread_id=thread)<>1
 THEN RAISE EXCEPTION 'duplicate customer message'; END IF;
 RESET ROLE;
 PERFORM set_config('request.jwt.claim.sub',peer::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',peer,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 IF public.post_gtr_chat_message(thread,'Hello',request) IS NOT NULL
 OR public.post_gtr_chat_message(thread,'Peer message',gen_random_uuid()) IS NOT NULL
 OR public.get_gtr_chat_write_status(thread,request) IS NOT NULL
 THEN RAISE EXCEPTION 'peer write or replay allowed'; END IF;
 RESET ROLE;
 PERFORM set_config('request.jwt.claim.sub',staff::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',staff,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 after_health:=public.get_gtr_customer_service_health(true);
 IF (after_health#>>'{first_party,active_threads}')::bigint IS DISTINCT FROM (before_health#>>'{first_party,active_threads}')::bigint+2
 OR (after_health#>>'{first_party,awaiting_staff_reply}')::bigint IS DISTINCT FROM (before_health#>>'{first_party,awaiting_staff_reply}')::bigint+1
 OR (after_health#>>'{first_party,opened_24h}')::bigint IS DISTINCT FROM (before_health#>>'{first_party,opened_24h}')::bigint+2
 OR jsonb_typeof(after_health->'whatsapp') IS DISTINCT FROM 'object'
 OR after_health::text LIKE '%'||customer::text||'%'
 THEN RAISE EXCEPTION 'service health lost queue scope or privacy'; END IF;
 FOREACH cohort IN ARRAY ARRAY['seven_days','thirty_days'] LOOP
  IF (after_health#>>ARRAY['first_response_history',cohort,'opened_threads'])::bigint IS DISTINCT FROM (before_health#>>ARRAY['first_response_history',cohort,'opened_threads'])::bigint+2
  OR (after_health#>>ARRAY['first_response_history',cohort,'customer_threads'])::bigint IS DISTINCT FROM (before_health#>>ARRAY['first_response_history',cohort,'customer_threads'])::bigint+1
  OR (after_health#>>ARRAY['first_response_history',cohort,'replied_threads'])::bigint IS DISTINCT FROM (before_health#>>ARRAY['first_response_history',cohort,'replied_threads'])::bigint
  THEN RAISE EXCEPTION 'unanswered cohort counts incorrect for %',cohort; END IF;
 END LOOP;
 staff_message:=public.post_gtr_chat_message(thread,'Staff reply',staff_request);
 IF staff_message IS NULL OR public.post_gtr_chat_message(thread,'Staff reply',staff_request) IS DISTINCT FROM staff_message
 OR public.get_gtr_chat_write_status(thread,staff_request) IS DISTINCT FROM staff_message
 OR public.get_gtr_chat_write_status(thread,request) IS NOT NULL
 THEN RAISE EXCEPTION 'staff idempotence failed'; END IF;
 PERFORM public.close_chat_thread(thread);
 after_health:=public.get_gtr_customer_service_health(false);
 IF (after_health#>>'{first_party,active_threads}')::bigint IS DISTINCT FROM (before_health#>>'{first_party,active_threads}')::bigint+1
 OR (after_health#>>'{first_party,closed_24h}')::bigint IS DISTINCT FROM (before_health#>>'{first_party,closed_24h}')::bigint+1
 OR (after_health#>>'{first_party,awaiting_staff_reply}')::bigint IS DISTINCT FROM (before_health#>>'{first_party,awaiting_staff_reply}')::bigint
 THEN RAISE EXCEPTION 'closed conversation retained in active service metrics'; END IF;

 IF public.post_gtr_chat_message(thread,'After close',gen_random_uuid()) IS NOT NULL
 THEN RAISE EXCEPTION 'closed thread accepted new write'; END IF;
 RESET ROLE;
 PERFORM set_config('request.jwt.claim.sub',customer::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',customer,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 IF public.post_gtr_chat_message(thread,'Hello',request) IS DISTINCT FROM first_message
 OR public.get_gtr_chat_write_status(thread,request) IS DISTINCT FROM first_message
 OR public.get_gtr_chat_write_status(thread,staff_request) IS NOT NULL
 OR (SELECT count(*) FROM public.chat_messages WHERE thread_id=thread)<>2
 THEN RAISE EXCEPTION 'closed thread replay changed history'; END IF;
 RESET ROLE;
 after_close_health:=after_health;
 -- Insert separate historical fixtures directly, without modifying any
 -- immutable messages or existing data. These remain rolled back.
 INSERT INTO public.chat_threads(id,customer_user_id,kind,status,created_at)
 VALUES (historical_thread,customer,'support','open',now()-interval '10 days'),
        (gen_random_uuid(),customer,'support','open',now()-interval '31 days');
 INSERT INTO public.chat_messages(thread_id,sender_user_id,sender_kind,body,created_at)
 VALUES (historical_thread,staff,'staff','Greeting',now()-interval '9 days'-interval '1 minute'),
        (historical_thread,customer,'customer','Question',now()-interval '9 days'),
        (historical_thread,staff,'staff','First reply',now()-interval '9 days'+interval '2 minutes'),
        (historical_thread,staff,'staff','Follow-up',now()-interval '9 days'+interval '5 minutes');
 PERFORM set_config('request.jwt.claim.sub',staff::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',staff,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 after_health:=public.get_gtr_customer_service_health(false);
 IF after_health#>'{first_response_history,seven_days}' IS DISTINCT FROM after_close_health#>'{first_response_history,seven_days}'
 OR (after_health#>>'{first_response_history,thirty_days,opened_threads}')::bigint IS DISTINCT FROM (after_close_health#>>'{first_response_history,thirty_days,opened_threads}')::bigint+1
 OR (after_health#>>'{first_response_history,thirty_days,customer_threads}')::bigint IS DISTINCT FROM (after_close_health#>>'{first_response_history,thirty_days,customer_threads}')::bigint+1
 OR (after_health#>>'{first_response_history,thirty_days,replied_threads}')::bigint IS DISTINCT FROM (after_close_health#>>'{first_response_history,thirty_days,replied_threads}')::bigint+1
 OR ((before_health#>>'{first_response_history,thirty_days,replied_threads}')::bigint=0
   AND (after_health#>>'{first_response_history,thirty_days,median_reply_seconds}')::bigint IS DISTINCT FROM 60)
 THEN RAISE EXCEPTION 'historical response cohort or elapsed time incorrect'; END IF;
 RESET ROLE;
END $$;
ROLLBACK;
