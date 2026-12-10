-- Preserve Gemini vectors and add an independently versioned OpenRouter space.
ALTER TABLE public.storefront_search_embeddings DROP CONSTRAINT storefront_search_embeddings_model_check;
ALTER TABLE public.storefront_search_embeddings ADD CONSTRAINT storefront_search_embeddings_model_check CHECK (model IN ('gemini-embedding-2:768:v1','openrouter:nemotron-3.5-embed-1b:768:v1'));
CREATE INDEX storefront_search_embeddings_openrouter_cosine_idx ON public.storefront_search_embeddings USING hnsw (embedding extensions.vector_cosine_ops) WHERE model='openrouter:nemotron-3.5-embed-1b:768:v1';
CREATE FUNCTION public.search_storefront_embeddings_model(p_embedding extensions.vector(768),p_model text,p_limit integer DEFAULT 24)
RETURNS TABLE(stock_item_id uuid, similarity double precision)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 WITH ranked AS (
 SELECT e.stock_item_id,1-(e.embedding OPERATOR(extensions.<=>) p_embedding) AS score
 FROM public.storefront_search_embeddings e
 WHERE e.model=p_model AND p_model IN ('gemini-embedding-2:768:v1','openrouter:nemotron-3.5-embed-1b:768:v1')
 ORDER BY e.embedding OPERATOR(extensions.<=>) p_embedding
 LIMIT least(greatest(coalesce(p_limit,24),1),50)*6
 ), grouped AS (SELECT r.stock_item_id,max(r.score) score FROM ranked r GROUP BY r.stock_item_id)
 SELECT g.stock_item_id,g.score FROM grouped g ORDER BY g.score DESC,g.stock_item_id LIMIT least(greatest(coalesce(p_limit,24),1),50);
$$;
REVOKE ALL ON FUNCTION public.search_storefront_embeddings_model(extensions.vector,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.search_storefront_embeddings_model(extensions.vector,text,integer) TO service_role;
NOTIFY pgrst,'reload schema';
