-- Report observed catalogue outcomes without retaining raw search terms.
ALTER TABLE private.gtr_waha_support_drafts ADD COLUMN catalogue_outcome text
  CHECK (catalogue_outcome IS NULL OR (draft_kind='handoff' AND catalogue_outcome IN ('no_public_match','lookup_unavailable')));
CREATE INDEX gtr_waha_catalogue_coverage_time
  ON private.gtr_waha_support_drafts (created_at) WHERE catalogue_outcome IS NOT NULL;

CREATE FUNCTION public.store_gtr_waha_support_draft(p_session text,p_account_id text,p_generation bigint,p_event_key text,p_kind text,p_text text,p_ownership_version bigint,p_product_ids uuid[],p_catalogue_outcome text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  existing private.gtr_waha_support_drafts%ROWTYPE;
  conversation private.gtr_waha_support_conversations%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('help','catalog','handoff') OR p_text IS NULL OR length(trim(p_text)) NOT BETWEEN 1 AND 2048 OR length(p_text)>2048 OR octet_length(p_text)>8192 THEN RETURN 'invalid'; END IF;
  SELECT c.* INTO conversation
  FROM private.gtr_waha_event_inbox i
  JOIN private.gtr_waha_account_binding b
    ON (b.session,b.account_id,b.generation)=(i.session,i.account_id,i.generation)
  JOIN private.gtr_waha_support_conversations c
    ON c.account_id=i.account_id AND c.sender=i.event->>'sender'
  WHERE (i.session,i.account_id,i.generation,i.event_key)=(p_session,p_account_id,p_generation,p_event_key)
    AND i.event->>'kind'='inbound' AND b.enabled
    AND NOT EXISTS (SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=i.account_id)
  FOR SHARE OF c;
  IF NOT FOUND THEN RETURN 'inactive'; END IF;
  IF conversation.assigned_to IS NOT NULL
    OR conversation.ownership_version IS DISTINCT FROM p_ownership_version THEN RETURN 'conflict'; END IF;
  IF p_product_ids IS NULL OR cardinality(p_product_ids) > 5
    OR EXISTS (SELECT 1 FROM unnest(p_product_ids) AS p(id) WHERE p.id IS NULL)
    OR (SELECT count(DISTINCT p.id) FROM unnest(p_product_ids) AS p(id)) <> cardinality(p_product_ids)
    OR (p_kind = 'catalog') <> (cardinality(p_product_ids) > 0) THEN RETURN 'invalid'; END IF;
  IF p_catalogue_outcome IS NOT NULL AND (p_kind<>'handoff' OR p_catalogue_outcome NOT IN ('no_public_match','lookup_unavailable')) THEN RETURN 'invalid'; END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(p_product_ids) AS p(id)
    WHERE NOT EXISTS (SELECT 1 FROM public.list_public_storefront_products(p_id=>p.id,p_limit=>1))
  ) THEN RETURN 'stale_evidence'; END IF;
  INSERT INTO private.gtr_waha_support_drafts(session,account_id,generation,event_key,draft_kind,draft_text,product_ids,catalogue_outcome)
    VALUES(p_session,p_account_id,p_generation,p_event_key,p_kind,p_text,p_product_ids,p_catalogue_outcome) ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN 'stored'; END IF;
  SELECT * INTO existing FROM private.gtr_waha_support_drafts d WHERE (d.session,d.account_id,d.generation,d.event_key)=(p_session,p_account_id,p_generation,p_event_key);
  IF existing.draft_kind IS NOT DISTINCT FROM p_kind AND existing.draft_text IS NOT DISTINCT FROM p_text AND existing.product_ids = p_product_ids AND existing.catalogue_outcome IS NOT DISTINCT FROM p_catalogue_outcome THEN RETURN 'duplicate'; END IF;
  RETURN 'conflict';
END $$;
REVOKE ALL ON FUNCTION public.store_gtr_waha_support_draft(text,text,bigint,text,text,text,bigint,uuid[],text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.store_gtr_waha_support_draft(text,text,bigint,text,text,text,bigint,uuid[],text) TO service_role;

-- Keep the earlier worker RPC available over a staged rollout.
CREATE OR REPLACE FUNCTION public.store_gtr_waha_support_draft(
  p_session text,p_account_id text,p_generation bigint,p_event_key text,
  p_kind text,p_text text,p_ownership_version bigint,p_product_ids uuid[] DEFAULT '{}'::uuid[]
) RETURNS text LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
  SELECT public.store_gtr_waha_support_draft(
    p_session,p_account_id,p_generation,p_event_key,p_kind,p_text,p_ownership_version,p_product_ids,NULL
  );
$$;

CREATE FUNCTION public.get_gtr_waha_catalogue_coverage(p_days integer DEFAULT 30)
RETURNS TABLE (no_match_conversations bigint, no_match_messages bigint, lookup_unavailable_messages bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM private.require_gtr_waha_chat_staff();
  IF p_days IS NULL OR p_days NOT IN (7,30,90) THEN
    RAISE EXCEPTION 'Unsupported activity period' USING ERRCODE='22023';
  END IF;
  RETURN QUERY
  SELECT count(DISTINCT c.id) FILTER (WHERE d.catalogue_outcome='no_public_match'),
         count(*) FILTER (WHERE d.catalogue_outcome='no_public_match'),
         count(*) FILTER (WHERE d.catalogue_outcome='lookup_unavailable')
  FROM private.gtr_waha_support_drafts d
  JOIN private.gtr_waha_event_inbox e USING (session,account_id,generation,event_key)
  JOIN private.gtr_waha_support_conversations c
    ON c.account_id=e.account_id AND c.sender=e.event->>'sender'
  WHERE d.catalogue_outcome IS NOT NULL AND d.created_at>=now()-make_interval(days=>p_days);
END;
$$;
REVOKE ALL ON FUNCTION public.get_gtr_waha_catalogue_coverage(integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_gtr_waha_catalogue_coverage(integer) TO authenticated;
NOTIFY pgrst,'reload schema';
