-- Count reviewed catalogue candidates by product and distinct conversation.
-- A matched candidate is evidence of an enquiry, not a sale or stock shortage.
CREATE INDEX gtr_waha_support_catalogue_evidence_time
  ON private.gtr_waha_support_drafts (created_at)
  WHERE cardinality(product_ids) > 0;

CREATE FUNCTION public.list_gtr_waha_catalogue_activity(p_days integer DEFAULT 30)
RETURNS TABLE (product_id uuid, product_title text, conversations bigint, messages bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private.require_gtr_waha_chat_staff();
  IF p_days IS NULL OR p_days NOT IN (7, 30, 90) THEN
    RAISE EXCEPTION 'Unsupported activity period' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH matches AS (
    SELECT candidate.product_id, count(DISTINCT c.id) AS conversations, count(*) AS messages
    FROM private.gtr_waha_support_drafts d
    JOIN private.gtr_waha_event_inbox e
      ON (e.session,e.account_id,e.generation,e.event_key) = (d.session,d.account_id,d.generation,d.event_key)
    JOIN private.gtr_waha_support_conversations c
      ON c.account_id = e.account_id AND c.sender = e.event->>'sender'
    CROSS JOIN LATERAL unnest(d.product_ids) AS candidate(product_id)
    WHERE cardinality(d.product_ids) > 0 AND d.created_at >= now() - make_interval(days=>p_days)
    GROUP BY candidate.product_id
    ORDER BY count(DISTINCT c.id) DESC, count(*) DESC, candidate.product_id
    LIMIT 50
  )
  SELECT m.product_id, p.title, m.conversations, m.messages
  FROM matches m
  LEFT JOIN LATERAL public.list_public_storefront_products(p_id=>m.product_id,p_limit=>1) p ON true
  ORDER BY m.conversations DESC, m.messages DESC, m.product_id;
END;
$$;
REVOKE ALL ON FUNCTION public.list_gtr_waha_catalogue_activity(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_gtr_waha_catalogue_activity(integer) TO authenticated;
NOTIFY pgrst, 'reload schema';
