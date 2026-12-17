-- Persist bounded verified public product references separately from the draft text.
ALTER TABLE private.gtr_waha_support_drafts ADD COLUMN product_ids uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE private.gtr_waha_support_drafts ADD CONSTRAINT gtr_waha_catalogue_evidence_bound
  CHECK (cardinality(product_ids) <= 5);
DROP FUNCTION public.store_gtr_waha_support_draft(text,text,bigint,text,text,text,bigint);
DROP FUNCTION public.list_gtr_waha_support_messages(uuid,integer);

CREATE FUNCTION public.store_gtr_waha_support_draft(p_session text,p_account_id text,p_generation bigint,p_event_key text,p_kind text,p_text text,p_ownership_version bigint,p_product_ids uuid[] DEFAULT '{}'::uuid[]) RETURNS text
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
  IF EXISTS (
    SELECT 1 FROM unnest(p_product_ids) AS p(id)
    WHERE NOT EXISTS (SELECT 1 FROM public.list_public_storefront_products(p_id=>p.id,p_limit=>1))
  ) THEN RETURN 'stale_evidence'; END IF;
  INSERT INTO private.gtr_waha_support_drafts(session,account_id,generation,event_key,draft_kind,draft_text,product_ids)
    VALUES(p_session,p_account_id,p_generation,p_event_key,p_kind,p_text,p_product_ids) ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN 'stored'; END IF;
  SELECT * INTO existing FROM private.gtr_waha_support_drafts d WHERE (d.session,d.account_id,d.generation,d.event_key)=(p_session,p_account_id,p_generation,p_event_key);
  IF existing.draft_kind IS NOT DISTINCT FROM p_kind AND existing.draft_text IS NOT DISTINCT FROM p_text AND existing.product_ids = p_product_ids THEN RETURN 'duplicate'; END IF;
  RETURN 'conflict';
END $$;
REVOKE ALL ON FUNCTION public.store_gtr_waha_support_draft(text,text,bigint,text,text,text,bigint,uuid[]) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.store_gtr_waha_support_draft(text,text,bigint,text,text,text,bigint,uuid[]) TO service_role;

CREATE FUNCTION public.list_gtr_waha_support_messages(p_conversation_id uuid, p_limit integer DEFAULT 50)
RETURNS TABLE (received_at timestamptz, message_text text, draft_kind text, draft_text text, product_ids uuid[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.require_gtr_waha_chat_staff();
  RETURN QUERY SELECT i.received_at, i.event->>'text', d.draft_kind, d.draft_text, coalesce(d.product_ids,'{}'::uuid[])
  FROM private.gtr_waha_support_conversations c
  JOIN private.gtr_waha_event_inbox i ON i.account_id = c.account_id
    AND i.event->>'sender' = c.sender AND i.event->>'kind' = 'inbound'
  LEFT JOIN private.gtr_waha_support_drafts d
    ON (d.session, d.account_id, d.generation, d.event_key) = (i.session, i.account_id, i.generation, i.event_key)
  WHERE c.id = p_conversation_id
  ORDER BY i.received_at DESC, i.event_key DESC
  LIMIT least(greatest(coalesce(p_limit, 50), 1), 100);
END;
$$;
REVOKE ALL ON FUNCTION public.list_gtr_waha_support_messages(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_gtr_waha_support_messages(uuid, integer) TO authenticated;

NOTIFY pgrst, 'reload schema';
