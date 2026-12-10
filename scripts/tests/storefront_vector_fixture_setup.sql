-- Run only against a fresh, isolated qualification database.
DO $$ BEGIN
 IF current_database() <> 'gtr_search_qualification_20261210' THEN RAISE EXCEPTION 'fixture database required'; END IF;
END $$;
CREATE SCHEMA extensions;
CREATE SCHEMA storage;
CREATE TABLE public.stock_items(id uuid PRIMARY KEY,title text,category text,qty integer);
CREATE TABLE public.stock_item_images(id uuid PRIMARY KEY,stock_item_id uuid REFERENCES public.stock_items(id),storage_path text);
CREATE TABLE storage.objects(bucket_id text,name text,updated_at timestamptz);
CREATE FUNCTION public.list_public_storefront_products(p_id uuid DEFAULT NULL,p_query text DEFAULT NULL,p_category_needles text[] DEFAULT ARRAY[]::text[],p_sort text DEFAULT 'name',p_min_usd numeric DEFAULT NULL,p_max_usd numeric DEFAULT NULL,p_limit integer DEFAULT 60)
RETURNS TABLE(stock_item_id uuid,title text,qty_saleable numeric,unit_price numeric,currency text,created_at timestamptz,reorder_point numeric,category text,discount_kind text,discount_value numeric,discount_description text,image_paths text[])
LANGUAGE sql STABLE AS $$
 SELECT s.id,s.title,s.qty::numeric,12.5::numeric,'USD'::text,now(),1::numeric,s.category,'none'::text,0::numeric,NULL::text,ARRAY(SELECT i.storage_path FROM public.stock_item_images i WHERE i.stock_item_id=s.id) FROM public.stock_items s WHERE s.qty>0 AND (p_id IS NULL OR s.id=p_id) ORDER BY s.id LIMIT p_limit
$$;
CREATE FUNCTION public.get_storefront_product_content(p_stock_item_id uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT jsonb_build_object('description','Published fixture description','specifications',jsonb_build_array(jsonb_build_object('label','Material','value','Steel'))) $$;
REVOKE ALL ON FUNCTION public.list_public_storefront_products(uuid,text,text[],text,numeric,numeric,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_public_storefront_products(uuid,text,text[],text,numeric,numeric,integer) TO anon,authenticated;
REVOKE ALL ON FUNCTION public.get_storefront_product_content(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_storefront_product_content(uuid) TO anon,authenticated;
DO $$ BEGIN
 IF has_function_privilege('service_role','public.list_public_storefront_products(uuid,text,text[],text,numeric,numeric,integer)','EXECUTE') OR has_function_privilege('service_role','public.get_storefront_product_content(uuid)','EXECUTE') THEN RAISE EXCEPTION 'fixture grants must reproduce production'; END IF;
END $$;
GRANT USAGE ON SCHEMA extensions,storage TO service_role;
GRANT SELECT ON public.stock_items,public.stock_item_images,storage.objects TO service_role;
INSERT INTO public.stock_items
SELECT ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'Fixture part '||i,'Filters',CASE WHEN i=151 THEN 0 ELSE 2 END
FROM generate_series(1,151) i;
INSERT INTO public.stock_item_images VALUES
('00000000-0000-4000-8000-000000000501','00000000-0000-4000-8000-000000000150','product-images/fixture150.jpg');
INSERT INTO storage.objects VALUES('product-images','fixture150.jpg',now());
