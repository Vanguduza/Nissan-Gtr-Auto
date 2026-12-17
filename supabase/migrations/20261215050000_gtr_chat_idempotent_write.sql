-- Idempotent first-party writes for web and native clients. Legacy RPC stays
-- available during rollout. WhatsApp dispatch remains a separate consent lane.
CREATE TABLE private.gtr_chat_write_requests (
  actor uuid NOT NULL,
  request_id uuid NOT NULL,
  message_id uuid NOT NULL REFERENCES public.chat_messages(id) ON DELETE CASCADE,
  PRIMARY KEY(actor,request_id),
  UNIQUE(message_id)
);
ALTER TABLE private.gtr_chat_write_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_chat_write_requests FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.post_gtr_chat_message(p_thread_id uuid,p_body text,p_request_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid:=auth.uid();
  thread public.chat_threads%ROWTYPE;
  prior public.chat_messages%ROWTYPE;
  body text:=nullif(btrim(coalesce(p_body,'')),'');
  v_message_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR v_actor IS NULL
    OR coalesce(auth.jwt()->>'is_anonymous','false')='true'
    OR p_thread_id IS NULL OR p_request_id IS NULL OR body IS NULL OR char_length(body)>4000
  THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('gtr-chat-write:'||v_actor::text||':'||p_request_id::text,0));
  SELECT t.* INTO thread FROM public.chat_threads t WHERE t.id=p_thread_id FOR UPDATE;
  IF NOT FOUND OR NOT coalesce(public._can_select_chat_thread(thread),false) THEN RETURN NULL; END IF;
  IF NOT coalesce((thread.customer_user_id=v_actor AND NOT public.is_staff())
    OR public.has_staff_role(public._chat_staff_roles()),false) THEN RETURN NULL; END IF;
  SELECT m.* INTO prior FROM private.gtr_chat_write_requests r
  JOIN public.chat_messages m ON m.id=r.message_id
  WHERE r.actor=v_actor AND r.request_id=p_request_id;
  IF FOUND THEN
    IF prior.thread_id=p_thread_id AND prior.sender_user_id=v_actor AND prior.body=body
    THEN RETURN prior.id; END IF;
    RETURN NULL;
  END IF;
  IF thread.status='closed' THEN RETURN NULL; END IF;
  v_message_id:=public.post_chat_message(p_thread_id,body);
  INSERT INTO private.gtr_chat_write_requests(actor,request_id,message_id)
  VALUES(v_actor,p_request_id,v_message_id);
  RETURN v_message_id;
END;
$$;
REVOKE ALL ON FUNCTION public.post_gtr_chat_message(uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.post_gtr_chat_message(uuid,text,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
