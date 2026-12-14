-- Read cursor and sources under one PostgreSQL statement snapshot.
-- Existing service-only RPCs stay available to earlier deployed indexers.
CREATE FUNCTION public.storefront_embedding_snapshot(p_after uuid DEFAULT NULL,p_limit integer DEFAULT 20)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT jsonb_build_object(
  'ids',coalesce((SELECT jsonb_agg(p.stock_item_id ORDER BY p.stock_item_id)
    FROM public.storefront_embedding_page(p_after,p_limit) p),'[]'::jsonb),
  'sources',coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.stock_item_id,s.source_key)
    FROM public.storefront_embedding_sources(p_after,p_limit) s),'[]'::jsonb)
 );
$$;
REVOKE ALL ON FUNCTION public.storefront_embedding_snapshot(uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.storefront_embedding_snapshot(uuid,integer) TO service_role;
NOTIFY pgrst,'reload schema';
