-- Server-only semantic index. The public retail RPC remains the authority for
-- price, saleability and response visibility. Never expose vectors or OEMs to customers.
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;
-- These existing functions expose only the public saleable retail projection
-- and published product content. Their original grants omit service_role.
-- The new invoker-only index functions need these exact read permissions.
GRANT EXECUTE ON FUNCTION public.list_public_storefront_products(uuid,text,text[],text,numeric,numeric,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_storefront_product_content(uuid) TO service_role;
CREATE TABLE public.storefront_search_embeddings (
  stock_item_id uuid NOT NULL REFERENCES public.stock_items(id) ON DELETE CASCADE,
  source_key text NOT NULL,
  source_revision text NOT NULL,
  model text NOT NULL CHECK (model = 'gemini-embedding-2:768:v1'),
  embedding extensions.vector(768) NOT NULL,
  indexed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(stock_item_id,source_key,model)
);
ALTER TABLE public.storefront_search_embeddings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.storefront_search_embeddings FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.storefront_search_embeddings TO service_role;
CREATE INDEX storefront_search_embeddings_cosine_idx ON public.storefront_search_embeddings
 USING hnsw (embedding extensions.vector_cosine_ops);

-- Keyset bounded work list, with freshness fingerprints for changed text/images.
-- Restrict all these routines to the existing server-side service role.
CREATE FUNCTION public.storefront_embedding_sources(p_after uuid DEFAULT NULL,p_limit integer DEFAULT 20)
RETURNS TABLE(stock_item_id uuid, source_key text,source_revision text,title text,category text,image_path text,document_text text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  WITH ids AS (
    SELECT s.id FROM public.stock_items s
     WHERE p_after IS NULL OR s.id>p_after ORDER BY s.id LIMIT least(greatest(coalesce(p_limit,20),1),50)
  ), retail AS (
    SELECT p.stock_item_id,p.title,p.category,p.image_paths,
       coalesce(public.get_storefront_product_content(p.stock_item_id),'{}'::jsonb) content
    FROM ids i CROSS JOIN LATERAL public.list_public_storefront_products(p_id=>i.id,p_limit=>1) p
  ), sources AS (
    SELECT r.stock_item_id,'text'::text source_key,md5(jsonb_build_array(r.title,r.category,r.content->'description',r.content->'specifications')::text) source_revision,
      r.title,r.category,NULL::text image_path,
      left(concat_ws(' ',r.title,r.category,r.content->>'description',(r.content->'specifications')::text),6000) document_text FROM retail r
    UNION ALL
    SELECT r.stock_item_id,'photo:'||i.id::text,md5(jsonb_build_array(i.storage_path,o.updated_at,r.title,r.category)::text),
      r.title,r.category,o.name,concat_ws(' ',r.title,r.category)
      FROM retail r JOIN public.stock_item_images i ON i.stock_item_id=r.stock_item_id
      JOIN storage.objects o ON o.bucket_id='product-images' AND o.name=regexp_replace(i.storage_path,'^product-images/','')
      WHERE i.storage_path=ANY(r.image_paths)
  )
  SELECT s.* FROM sources s ORDER BY s.stock_item_id,s.source_key;
$$;
REVOKE ALL ON FUNCTION public.storefront_embedding_sources(uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.storefront_embedding_sources(uuid,integer) TO service_role;

CREATE FUNCTION public.storefront_embedding_page(p_after uuid DEFAULT NULL,p_limit integer DEFAULT 20)
RETURNS TABLE(stock_item_id uuid)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT id FROM public.stock_items WHERE p_after IS NULL OR id>p_after ORDER BY id LIMIT least(greatest(coalesce(p_limit,20),1),50);
$$;
REVOKE ALL ON FUNCTION public.storefront_embedding_page(uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.storefront_embedding_page(uuid,integer) TO service_role;

CREATE FUNCTION public.search_storefront_embeddings(p_embedding extensions.vector(768), p_limit integer DEFAULT 24)
RETURNS TABLE(stock_item_id uuid, similarity double precision)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 WITH ranked AS (
 SELECT e.stock_item_id,1-(e.embedding OPERATOR(extensions.<=>) p_embedding) AS score
 FROM public.storefront_search_embeddings e
 WHERE e.model='gemini-embedding-2:768:v1'
 ORDER BY e.embedding OPERATOR(extensions.<=>) p_embedding
 LIMIT least(greatest(coalesce(p_limit,24),1),50)*6
 ), grouped AS (SELECT r.stock_item_id,max(r.score) score FROM ranked r GROUP BY r.stock_item_id)
 SELECT g.stock_item_id,g.score FROM grouped g ORDER BY g.score DESC,g.stock_item_id LIMIT least(greatest(coalesce(p_limit,24),1),50);
$$;
REVOKE ALL ON FUNCTION public.search_storefront_embeddings(extensions.vector,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.search_storefront_embeddings(extensions.vector,integer) TO service_role;
-- Batched hydration avoids per-candidate HTTP requests and reuses the existing
-- bounded public projection. Only the Edge search service may execute this.
CREATE FUNCTION public.resolve_storefront_search_products(p_ids uuid[])
RETURNS TABLE(stock_item_id uuid,title text,qty_saleable numeric,unit_price numeric,currency text,created_at timestamptz,reorder_point numeric,category text,discount_kind text,discount_value numeric,discount_description text,image_paths text[])
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT p.* FROM unnest(p_ids[1:60]) WITH ORDINALITY AS u(id,ordinal)
 CROSS JOIN LATERAL public.list_public_storefront_products(p_id=>u.id,p_limit=>1) p
 ORDER BY u.ordinal;
$$;
REVOKE ALL ON FUNCTION public.resolve_storefront_search_products(uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_storefront_search_products(uuid[]) TO service_role;
NOTIFY pgrst,'reload schema';
