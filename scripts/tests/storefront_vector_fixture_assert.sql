DO $$ BEGIN
 IF current_database() <> 'gtr_search_qualification_20261210' THEN RAISE EXCEPTION 'fixture database required'; END IF;
 IF has_table_privilege('anon','public.storefront_search_embeddings','SELECT') OR has_table_privilege('authenticated','public.storefront_search_embeddings','SELECT') THEN RAISE EXCEPTION 'public vector access'; END IF;
 IF has_function_privilege('anon','public.search_storefront_embeddings(extensions.vector,integer)','EXECUTE') OR has_function_privilege('authenticated','public.search_storefront_embeddings(extensions.vector,integer)','EXECUTE') THEN RAISE EXCEPTION 'public vector RPC'; END IF;
 IF has_function_privilege('anon','public.resolve_storefront_search_products(uuid[])','EXECUTE') THEN RAISE EXCEPTION 'public bulk access'; END IF;
 IF NOT has_function_privilege('service_role','public.search_storefront_embeddings(extensions.vector,integer)','EXECUTE') THEN RAISE EXCEPTION 'missing service RPC'; END IF;
END $$;
SET ROLE service_role;
DO $$ DECLARE n integer; photo text; hit uuid; changed text; BEGIN
 SELECT count(*) INTO n FROM public.storefront_embedding_page('00000000-0000-4000-8000-000000000149',20);
 IF n<>2 THEN RAISE EXCEPTION 'keyset page %',n; END IF;
 SELECT count(*) INTO n FROM public.storefront_embedding_sources('00000000-0000-4000-8000-000000000149',20);
 IF n<>2 THEN RAISE EXCEPTION 'expected text + photo, no unavailable item; got %',n; END IF;
 SELECT source_revision INTO photo FROM public.storefront_embedding_sources('00000000-0000-4000-8000-000000000149',20) WHERE source_key LIKE 'photo:%';
 IF photo IS NULL THEN RAISE EXCEPTION 'missing published photo'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.storefront_embedding_sources('00000000-0000-4000-8000-000000000149',20) WHERE source_key='text' AND document_text LIKE '%Steel%') THEN RAISE EXCEPTION 'published specifications not indexed'; END IF;
 SELECT count(*) INTO n FROM public.resolve_storefront_search_products(ARRAY['00000000-0000-4000-8000-000000000150'::uuid,'00000000-0000-4000-8000-000000000151'::uuid]);
 IF n<>1 THEN RAISE EXCEPTION 'bulk hydration leaked unavailable stock'; END IF;
 INSERT INTO public.storefront_search_embeddings(stock_item_id,source_key,source_revision,model,embedding)
 VALUES ('00000000-0000-4000-8000-000000000001','text','fixture','gemini-embedding-2:768:v1',('['||'0,1,'||repeat('0,',765)||'0]')::extensions.vector),
        ('00000000-0000-4000-8000-000000000150','text','fixture','gemini-embedding-2:768:v1',('['||'1,'||repeat('0,',766)||'0]')::extensions.vector),
        ('00000000-0000-4000-8000-000000000150','photo:fixture','fixture','gemini-embedding-2:768:v1',('['||'1,'||repeat('0,',766)||'0]')::extensions.vector);
 SELECT stock_item_id INTO hit FROM public.search_storefront_embeddings(('['||'1,'||repeat('0,',766)||'0]')::extensions.vector,2) LIMIT 1;
 IF hit<>'00000000-0000-4000-8000-000000000150' THEN RAISE EXCEPTION 'incorrect ranking %',hit; END IF;
 SELECT count(*) INTO n FROM public.search_storefront_embeddings(('['||'1,'||repeat('0,',766)||'0]')::extensions.vector,10);
 IF n<>2 THEN RAISE EXCEPTION 'vector source deduplication failed'; END IF;
 RAISE NOTICE 'PASS: cursor, published image, unavailable exclusion, vector ranking and deduplication';
END $$;
DO $$ DECLARE n integer; hit uuid; BEGIN
 IF has_function_privilege('anon','public.search_storefront_embeddings_model(extensions.vector,text,integer)','EXECUTE') OR has_function_privilege('authenticated','public.search_storefront_embeddings_model(extensions.vector,text,integer)','EXECUTE') THEN RAISE EXCEPTION 'public OpenRouter vector RPC'; END IF;
 INSERT INTO public.storefront_search_embeddings(stock_item_id,source_key,source_revision,model,embedding) VALUES ('00000000-0000-4000-8000-000000000001','text','fixture','openrouter:nemotron-3.5-embed-1b:768:v1',('['||'1,'||repeat('0,',766)||'0]')::extensions.vector);
 SELECT stock_item_id INTO hit FROM public.search_storefront_embeddings_model(('['||'1,'||repeat('0,',766)||'0]')::extensions.vector,'openrouter:nemotron-3.5-embed-1b:768:v1',2) LIMIT 1;
 IF hit IS DISTINCT FROM '00000000-0000-4000-8000-000000000001'::uuid THEN RAISE EXCEPTION 'OpenRouter model space incorrect'; END IF;
 SELECT count(*) INTO n FROM public.search_storefront_embeddings_model(('['||'1,'||repeat('0,',766)||'0]')::extensions.vector,'openrouter:nemotron-3.5-embed-1b:768:v1',10);
 IF n<>1 THEN RAISE EXCEPTION 'model spaces mixed'; END IF;
 SELECT stock_item_id INTO hit FROM public.search_storefront_embeddings(('['||'1,'||repeat('0,',766)||'0]')::extensions.vector,2) LIMIT 1;
 IF hit IS DISTINCT FROM '00000000-0000-4000-8000-000000000150'::uuid THEN RAISE EXCEPTION 'Gemini ranking changed'; END IF;
 RAISE NOTICE 'PASS: vector model isolation and service-only access';
END $$;
RESET ROLE;
SELECT 'PASS: service-only vector access';
