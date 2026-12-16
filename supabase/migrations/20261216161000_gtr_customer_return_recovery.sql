-- Private idempotency ledger for explicit customer return submissions.
-- Legacy customer and staff workflows retain their existing authority.
CREATE TABLE private.gtr_customer_return_writes (
 actor uuid NOT NULL,
 request_id uuid NOT NULL,
 invoice_id uuid,
 lines jsonb,
 return_request_id uuid REFERENCES public.customer_return_requests(id),
 abandoned_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(actor,request_id),
 UNIQUE(return_request_id),
 CHECK ((return_request_id IS NOT NULL AND invoice_id IS NOT NULL AND lines IS NOT NULL AND abandoned_at IS NULL) OR
 (return_request_id IS NULL AND invoice_id IS NULL AND lines IS NULL AND abandoned_at IS NOT NULL))
);
ALTER TABLE private.gtr_customer_return_writes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_customer_return_writes FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.submit_gtr_customer_return(p_invoice_id uuid,p_lines jsonb,p_request_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid:=private.verified_gtr_customer();
 previous private.gtr_customer_return_writes%ROWTYPE;
 canonical jsonb;
 item jsonb;
 quantity numeric;
 result uuid;
BEGIN
 IF v_actor IS NULL OR p_invoice_id IS NULL OR p_request_id IS NULL OR p_lines IS NULL
 OR jsonb_typeof(p_lines)<>'array' THEN RETURN NULL; END IF;
 IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 50 THEN RETURN NULL; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p_lines)
 LOOP
   IF jsonb_typeof(item)<>'object' OR NOT (item ? 'sales_invoice_line_id' AND item ? 'qty')
   OR (SELECT count(*) FROM jsonb_object_keys(item))<>2
   OR jsonb_typeof(item->'sales_invoice_line_id')<>'string'
   OR jsonb_typeof(item->'qty')<>'number'
   OR (item->>'sales_invoice_line_id') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
   THEN RETURN NULL; END IF;
   quantity:=(item->>'qty')::numeric;
   IF quantity<=0 OR quantity>1000000000 OR round(quantity,3)<>quantity THEN RETURN NULL; END IF;
 END LOOP;
 IF (SELECT count(DISTINCT (value->>'sales_invoice_line_id')::uuid) FROM jsonb_array_elements(p_lines))<>jsonb_array_length(p_lines)
 THEN RETURN NULL; END IF;
 SELECT jsonb_agg(jsonb_build_object('sales_invoice_line_id',(value->>'sales_invoice_line_id')::uuid,
    'qty',round((value->>'qty')::numeric,3)) ORDER BY (value->>'sales_invoice_line_id')::uuid)
 INTO canonical FROM jsonb_array_elements(p_lines);

 PERFORM pg_advisory_xact_lock(hashtextextended('gtr-return:'||v_actor::text||':'||p_request_id::text,0));
 SELECT w.* INTO previous FROM private.gtr_customer_return_writes w
 WHERE w.actor=v_actor AND w.request_id=p_request_id;
 IF FOUND THEN
   IF previous.invoice_id=p_invoice_id AND previous.lines=canonical
      AND public.get_gtr_customer_case_status(previous.return_request_id,'return') IS NOT NULL
   THEN RETURN previous.return_request_id; END IF;
   RETURN NULL;
 END IF;
 result:=public.request_customer_return(p_invoice_id,canonical);
 IF result IS NULL THEN RETURN NULL; END IF;
 IF public.get_gtr_customer_case_status(result,'return') IS NULL THEN
    RAISE EXCEPTION 'return ownership could not be verified' USING ERRCODE='42501';
 END IF;
 INSERT INTO private.gtr_customer_return_writes(actor,request_id,invoice_id,lines,return_request_id)
 VALUES(v_actor,p_request_id,p_invoice_id,canonical,result);
 RETURN result;
END;
$$;

CREATE FUNCTION public.get_gtr_customer_return_write_status(p_request_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT w.return_request_id FROM private.gtr_customer_return_writes w
 WHERE w.actor=private.verified_gtr_customer() AND w.request_id=p_request_id
 AND public.get_gtr_customer_case_status(w.return_request_id,'return') IS NOT NULL
$$;

-- A tombstone fences a delayed retry. It never cancels an existing return.
CREATE FUNCTION public.abandon_gtr_customer_return_write(p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid:=private.verified_gtr_customer();
 previous private.gtr_customer_return_writes%ROWTYPE;
BEGIN
 IF v_actor IS NULL OR p_request_id IS NULL THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('gtr-return:'||v_actor::text||':'||p_request_id::text,0));
 SELECT w.* INTO previous FROM private.gtr_customer_return_writes w
 WHERE w.actor=v_actor AND w.request_id=p_request_id;
 IF FOUND THEN
   IF previous.return_request_id IS NOT NULL THEN
     IF public.get_gtr_customer_case_status(previous.return_request_id,'return') IS NULL THEN RETURN NULL; END IF;
     RETURN jsonb_build_object('status','confirmed','case_id',previous.return_request_id);
   END IF;
   RETURN jsonb_build_object('status','abandoned');
 END IF;
 INSERT INTO private.gtr_customer_return_writes(actor,request_id,abandoned_at)
 VALUES(v_actor,p_request_id,clock_timestamp());
 RETURN jsonb_build_object('status','abandoned');
END;
$$;
CREATE FUNCTION public.list_gtr_customer_cases(p_kind text,p_before_at timestamptz DEFAULT NULL,p_before_id uuid DEFAULT NULL,p_limit integer DEFAULT 25)
RETURNS TABLE(id uuid,kind text,status text,updated_at timestamptz,invoice_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid:=private.verified_gtr_customer();
BEGIN
 IF v_actor IS NULL OR (p_before_at IS NULL)<>(p_before_id IS NULL) THEN RETURN; END IF;
 IF p_kind='return' THEN
   RETURN QUERY SELECT r.id,'return'::text,r.status::text,r.updated_at,r.source_invoice_id
   FROM public.customer_return_requests r
   JOIN public.customers c ON c.id=r.customer_id AND c.profile_id=v_actor
   JOIN public.sales_invoices i ON i.id=r.source_invoice_id AND i.customer_id=c.id
   WHERE p_before_at IS NULL OR (r.updated_at,r.id)<(p_before_at,p_before_id)
   ORDER BY r.updated_at DESC,r.id DESC LIMIT least(greatest(coalesce(p_limit,25),1),50);
 ELSIF p_kind='warranty' THEN
   RETURN QUERY SELECT w.id,'warranty'::text,w.status::text,w.updated_at,w.sales_invoice_id
   FROM public.warranty_claims w
   JOIN public.customers c ON c.id=w.customer_id AND c.profile_id=v_actor
   JOIN public.sales_invoices i ON i.id=w.sales_invoice_id AND i.customer_id=c.id
   WHERE p_before_at IS NULL OR (w.updated_at,w.id)<(p_before_at,p_before_id)
   ORDER BY w.updated_at DESC,w.id DESC LIMIT least(greatest(coalesce(p_limit,25),1),50);
 END IF;
END;
$$;
CREATE INDEX gtr_return_cases_customer_updated ON public.customer_return_requests(customer_id,updated_at DESC,id DESC);
CREATE INDEX gtr_warranty_cases_customer_updated ON public.warranty_claims(customer_id,updated_at DESC,id DESC) WHERE sales_invoice_id IS NOT NULL;
REVOKE ALL ON FUNCTION public.submit_gtr_customer_return(uuid,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.get_gtr_customer_return_write_status(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.abandon_gtr_customer_return_write(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.list_gtr_customer_cases(text,timestamptz,uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.submit_gtr_customer_return(uuid,jsonb,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_gtr_customer_return_write_status(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.abandon_gtr_customer_return_write(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_gtr_customer_cases(text,timestamptz,uuid,integer) TO authenticated;
NOTIFY pgrst,'reload schema';
