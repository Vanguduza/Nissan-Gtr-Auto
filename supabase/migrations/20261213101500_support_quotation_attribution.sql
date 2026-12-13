-- An explicit staff association supplies evidence for conversation-to-quotation reporting.
CREATE TABLE private.gtr_quotation_source_threads (
  quotation_id uuid PRIMARY KEY REFERENCES public.pos_quotations(id) ON DELETE CASCADE,
  thread_id uuid NOT NULL REFERENCES public.chat_threads(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL,
  customer_user_id uuid NOT NULL,
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.gtr_quotation_source_threads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_quotation_source_threads FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX gtr_quotation_source_threads_thread_idx
  ON private.gtr_quotation_source_threads(thread_id);

CREATE FUNCTION private.can_attribute_gtr_quotation(p_thread public.chat_threads)
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT auth.uid() IS NOT NULL AND p_thread.kind='parts'
    AND (
      public.has_staff_role(ARRAY['admin']::public.staff_role[])
      OR (p_thread.assigned_to=auth.uid() AND public.has_staff_role(ARRAY['sales']::public.staff_role[]))
    )
$$;
REVOKE ALL ON FUNCTION private.can_attribute_gtr_quotation(public.chat_threads)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.list_gtr_thread_quotation_candidates(p_thread_id uuid)
RETURNS TABLE(id uuid, number text, status text, linked boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT q.id,q.document_number,q.status::text,source.thread_id IS NOT NULL
  FROM public.chat_threads t
  JOIN public.customers c ON c.profile_id=t.customer_user_id
  JOIN public.pos_quotations q ON q.customer_id=c.id
  LEFT JOIN private.gtr_quotation_source_threads source ON source.quotation_id=q.id
  WHERE t.id=p_thread_id AND private.can_attribute_gtr_quotation(t)
    AND q.status NOT IN ('draft','cancelled')
    AND (source.thread_id IS NULL OR (
      source.thread_id=t.id AND source.customer_id=q.customer_id
      AND source.customer_user_id=t.customer_user_id
    ))
  ORDER BY (source.thread_id IS NOT NULL) DESC,q.created_at DESC,q.id LIMIT 25
$$;

CREATE FUNCTION public.link_gtr_thread_quotation(p_thread_id uuid,p_quotation_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  thread public.chat_threads%ROWTYPE;
  quotation_owner uuid;
BEGIN
  SELECT * INTO thread FROM public.chat_threads WHERE id=p_thread_id FOR SHARE;
  IF NOT FOUND OR NOT coalesce(private.can_attribute_gtr_quotation(thread),false) THEN RETURN false; END IF;

  SELECT q.customer_id INTO quotation_owner
  FROM public.pos_quotations q
  JOIN public.customers c ON c.id=q.customer_id AND c.profile_id=thread.customer_user_id
  WHERE q.id=p_quotation_id AND q.status NOT IN ('draft','cancelled')
  FOR UPDATE OF q;
  IF NOT FOUND THEN RETURN false; END IF;

  INSERT INTO private.gtr_quotation_source_threads(quotation_id,thread_id,customer_id,customer_user_id,recorded_by)
  VALUES(p_quotation_id,thread.id,quotation_owner,thread.customer_user_id,auth.uid())
  ON CONFLICT(quotation_id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN EXISTS (
      SELECT 1 FROM private.gtr_quotation_source_threads link
      WHERE link.quotation_id=p_quotation_id AND link.thread_id=thread.id
        AND link.customer_id=quotation_owner AND link.customer_user_id=thread.customer_user_id);
  END IF;
  PERFORM public._log_pos_action('quotation_support_thread_linked','pos_quotations',
    p_quotation_id,NULL,jsonb_build_object('thread_id',thread.id),NULL);
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.list_gtr_thread_quotation_candidates(uuid),
  public.link_gtr_thread_quotation(uuid,uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.list_gtr_thread_quotation_candidates(uuid),
  public.link_gtr_thread_quotation(uuid,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
