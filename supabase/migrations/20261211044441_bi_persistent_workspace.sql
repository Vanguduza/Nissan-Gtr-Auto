-- Private per-user analytical notebook. Saved results are historical copies, never authority for new queries.
CREATE TABLE private.bi_workspace_entries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 scope text NOT NULL, warehouse_id uuid, kind text NOT NULL CHECK(kind IN ('query','conversation')),
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 100), period_from timestamptz NOT NULL, period_to timestamptz NOT NULL,
 payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=524288),
 access_fingerprint jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.bi_workspace_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.bi_workspace_entries FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX bi_workspace_owner_scope_idx ON private.bi_workspace_entries(owner_id,scope,warehouse_id,kind,updated_at DESC);
CREATE FUNCTION private.bi_workspace_access(p_scope text,p_from timestamptz,p_to timestamptz,p_warehouse_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE c jsonb; roles jsonb; modules jsonb; permissions jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT coalesce(public.is_staff(),false) THEN RAISE EXCEPTION 'staff session required'; END IF;
 PERFORM private.bi_check_period_v1(p_from,p_to);
 IF p_scope='warehouse' THEN
  PERFORM public._assert_ai_stores_staff();
  IF NOT coalesce(private.staff_module_allowed('warehouse'),false) OR NOT EXISTS(SELECT 1 FROM public.warehouses WHERE id=p_warehouse_id AND is_active AND NOT is_quarantine) THEN RAISE EXCEPTION 'warehouse scope required'; END IF;
 ELSIF p_warehouse_id IS NOT NULL THEN RAISE EXCEPTION 'unexpected warehouse';
 ELSIF p_scope='operations' THEN PERFORM public._assert_ai_analytics_staff(); IF NOT coalesce(private.staff_module_allowed('analytics'),false) THEN RAISE EXCEPTION 'analytics scope required'; END IF;
 ELSE PERFORM public.get_staff_ai_skill_data(p_scope,p_from,p_to); END IF;
 c:=public.get_staff_bi_catalog(p_scope,p_from,p_to,p_warehouse_id);
 SELECT coalesce(jsonb_agg(role::text ORDER BY role::text),'[]') INTO roles FROM public.staff_roles WHERE user_id=auth.uid();
 modules:=public.my_module_access();
 -- Capture explicit dashboard permissions as well as the BI catalogue, including legacy aggregate data.
 IF p_scope IN ('business','operations') THEN permissions:=public.get_staff_overview_dashboard(p_from,p_to)->'permissions'; END IF;
 RETURN jsonb_build_object('roles',roles,'modules',modules,'permissions',permissions,'datasets',(SELECT coalesce(jsonb_agg(key ORDER BY key),'[]') FROM jsonb_object_keys(c->'datasets') key));
END $$;
REVOKE ALL ON FUNCTION private.bi_workspace_access(text,timestamptz,timestamptz,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.save_staff_bi_workspace(p_scope text,p_from timestamptz,p_to timestamptz,p_kind text,p_title text,p_payload jsonb,p_warehouse_id uuid DEFAULT NULL,p_id uuid DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE fingerprint jsonb; out_id uuid; n integer;
BEGIN
 fingerprint:=private.bi_workspace_access(p_scope,p_from,p_to,p_warehouse_id);
 IF p_kind NOT IN ('query','conversation') OR p_kind IS NULL OR p_title IS NULL OR length(btrim(p_title)) NOT BETWEEN 1 AND 100 OR p_payload IS NULL OR jsonb_typeof(p_payload)<>'object' OR octet_length(p_payload::text)>524288 THEN RAISE EXCEPTION 'invalid workspace entry'; END IF;
 IF p_kind='query' THEN
  IF jsonb_typeof(p_payload->'query') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'saved query required'; END IF;
  -- Verify the same query through the governed engine before persisting its definition.
  PERFORM public.query_staff_bi(p_scope,p_from,p_to,p_payload->'query',p_warehouse_id);
  p_payload:=jsonb_build_object('query',p_payload->'query');
 ELSE
  IF jsonb_typeof(p_payload->'turns') IS DISTINCT FROM 'array' OR jsonb_array_length(p_payload->'turns')>12 THEN RAISE EXCEPTION 'invalid conversation'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_payload->'turns') t WHERE jsonb_typeof(t)<>'object' OR jsonb_typeof(t->'question') IS DISTINCT FROM 'string' OR length(t->>'question') NOT BETWEEN 1 AND 600 OR jsonb_typeof(t->'answer') IS DISTINCT FROM 'object') THEN RAISE EXCEPTION 'invalid conversation turn'; END IF;
  p_payload:=jsonb_build_object('turns',p_payload->'turns');
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('bi-workspace:'||auth.uid()::text,0));
 IF p_id IS NULL THEN
  SELECT count(*) INTO n FROM private.bi_workspace_entries WHERE owner_id=auth.uid();
  IF n>=100 THEN RAISE EXCEPTION 'workspace limit reached; delete an old entry first'; END IF;
  INSERT INTO private.bi_workspace_entries(owner_id,scope,warehouse_id,kind,title,period_from,period_to,payload,access_fingerprint) VALUES(auth.uid(),p_scope,p_warehouse_id,p_kind,btrim(p_title),p_from,p_to,p_payload,fingerprint) RETURNING id INTO out_id;
 ELSE
  UPDATE private.bi_workspace_entries SET title=btrim(p_title),period_from=p_from,period_to=p_to,payload=p_payload,updated_at=now(),access_fingerprint=fingerprint WHERE id=p_id AND owner_id=auth.uid() AND scope=p_scope AND warehouse_id IS NOT DISTINCT FROM p_warehouse_id AND kind=p_kind AND access_fingerprint=fingerprint RETURNING id INTO out_id;
  IF out_id IS NULL THEN RAISE EXCEPTION 'workspace entry unavailable'; END IF;
 END IF;
 RETURN out_id;
END $$;
CREATE FUNCTION public.list_staff_bi_workspace(p_scope text,p_from timestamptz,p_to timestamptz,p_kind text,p_warehouse_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE f jsonb;
BEGIN
 f:=private.bi_workspace_access(p_scope,p_from,p_to,p_warehouse_id);
 RETURN (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY updated_at DESC),'[]') FROM (SELECT id,title,period_from,period_to,updated_at FROM private.bi_workspace_entries WHERE owner_id=auth.uid() AND scope=p_scope AND warehouse_id IS NOT DISTINCT FROM p_warehouse_id AND kind=p_kind AND access_fingerprint=f ORDER BY updated_at DESC LIMIT 100)x);
END $$;
CREATE FUNCTION public.get_staff_bi_workspace(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE e private.bi_workspace_entries%ROWTYPE; f jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT coalesce(public.is_staff(),false) THEN RAISE EXCEPTION 'staff session required'; END IF;
 SELECT * INTO e FROM private.bi_workspace_entries WHERE id=p_id AND owner_id=auth.uid();
 IF NOT FOUND THEN RAISE EXCEPTION 'workspace entry unavailable'; END IF;
 f:=private.bi_workspace_access(e.scope,e.period_from,e.period_to,e.warehouse_id);
 IF f IS DISTINCT FROM e.access_fingerprint THEN RAISE EXCEPTION 'workspace entry unavailable after access change'; END IF;
 RETURN jsonb_build_object('id',e.id,'kind',e.kind,'scope',e.scope,'warehouse_id',e.warehouse_id,'title',e.title,'period_from',e.period_from,'period_to',e.period_to,'payload',e.payload,'updated_at',e.updated_at);
END $$;
CREATE FUNCTION public.delete_staff_bi_workspace(p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'session required'; END IF;
 DELETE FROM private.bi_workspace_entries WHERE id=p_id AND owner_id=auth.uid(); RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.save_staff_bi_workspace(text,timestamptz,timestamptz,text,text,jsonb,uuid,uuid),public.list_staff_bi_workspace(text,timestamptz,timestamptz,text,uuid),public.get_staff_bi_workspace(uuid),public.delete_staff_bi_workspace(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.save_staff_bi_workspace(text,timestamptz,timestamptz,text,text,jsonb,uuid,uuid),public.list_staff_bi_workspace(text,timestamptz,timestamptz,text,uuid),public.get_staff_bi_workspace(uuid),public.delete_staff_bi_workspace(uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
