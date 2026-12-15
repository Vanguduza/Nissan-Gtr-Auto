BEGIN;
DO $$
DECLARE
 customer uuid:='c0000000-0000-4000-8000-0000000000a1';
 peer uuid:='c0000000-0000-4000-8000-0000000000b2';
 staff uuid:='a0000000-0000-4000-8000-000000000001';
 thread uuid; other_thread uuid; first_message uuid; staff_message uuid;
 request uuid:=gen_random_uuid(); staff_request uuid:=gen_random_uuid();
BEGIN
 IF has_function_privilege('anon','public.post_gtr_chat_message(uuid,text,uuid)','EXECUTE')
 OR has_function_privilege('service_role','public.post_gtr_chat_message(uuid,text,uuid)','EXECUTE')
 OR NOT has_function_privilege('authenticated','public.post_gtr_chat_message(uuid,text,uuid)','EXECUTE')
 OR has_function_privilege('anon','public.get_gtr_chat_write_status(uuid,uuid)','EXECUTE')
 OR has_function_privilege('service_role','public.get_gtr_chat_write_status(uuid,uuid)','EXECUTE')
 OR NOT has_function_privilege('authenticated','public.get_gtr_chat_write_status(uuid,uuid)','EXECUTE')
 OR has_table_privilege('authenticated','private.gtr_chat_write_requests','SELECT')
 THEN RAISE EXCEPTION 'invalid chat write grants'; END IF;
 PERFORM set_config('request.jwt.claim.sub',customer::text,true);
 PERFORM set_config('request.jwt.claim.role','authenticated',true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',customer,'role','authenticated')::text,true);
 SET LOCAL ROLE authenticated;
 thread:=public.start_chat_thread('support','Idempotent fixture',NULL);
 other_thread:=public.start_chat_thread('support','Second fixture',NULL);
 first_message:=public.post_gtr_chat_message(thread,'Hello',request);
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
 staff_message:=public.post_gtr_chat_message(thread,'Staff reply',staff_request);
 IF staff_message IS NULL OR public.post_gtr_chat_message(thread,'Staff reply',staff_request) IS DISTINCT FROM staff_message
 OR public.get_gtr_chat_write_status(thread,staff_request) IS DISTINCT FROM staff_message
 OR public.get_gtr_chat_write_status(thread,request) IS NOT NULL
 THEN RAISE EXCEPTION 'staff idempotence failed'; END IF;
 PERFORM public.close_chat_thread(thread);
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
END $$;
ROLLBACK;
