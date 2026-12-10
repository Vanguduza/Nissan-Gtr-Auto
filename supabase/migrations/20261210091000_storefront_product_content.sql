-- Staff-curated public product content, separate from technical EPC identity.
CREATE TABLE private.storefront_product_content(
 stock_item_id uuid PRIMARY KEY REFERENCES public.stock_items(id) ON DELETE CASCADE,
 description text NOT NULL DEFAULT '' CHECK(length(description)<=2000),
 specifications jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(specifications)='array' AND jsonb_array_length(specifications)<=16),
 installation_notes text NOT NULL DEFAULT '' CHECK(length(installation_notes)<=3000),
 video_url text CHECK(video_url IS NULL OR (length(video_url)<=300 AND video_url ~ '^https://(www\.youtube\.com/watch\?v=[A-Za-z0-9_-]{11}|youtu\.be/[A-Za-z0-9_-]{11}|vimeo\.com/[0-9]+)$')),
 published boolean NOT NULL DEFAULT false,
 updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.storefront_product_content ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.storefront_product_content FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.get_storefront_product_content(p_stock_item_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('description',c.description,'specifications',c.specifications,'installation_notes',c.installation_notes,'video_url',c.video_url)
 FROM private.storefront_product_content c
 WHERE c.stock_item_id=p_stock_item_id AND c.published AND EXISTS(SELECT 1 FROM public.list_public_storefront_products(p_id=>p_stock_item_id,p_limit=>1));
$$;
REVOKE ALL ON FUNCTION public.get_storefront_product_content(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_storefront_product_content(uuid) TO anon,authenticated;
CREATE FUNCTION public.get_staff_storefront_product_content(p_stock_item_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT coalesce(public.has_staff_role(ARRAY['admin','sales','warehouse']::public.staff_role[]) AND private.staff_module_allowed('crm'),false) THEN RAISE EXCEPTION 'staff role required'; END IF;
 RETURN (SELECT to_jsonb(c) FROM private.storefront_product_content c WHERE c.stock_item_id=p_stock_item_id);
END; $$;
REVOKE ALL ON FUNCTION public.get_staff_storefront_product_content(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_staff_storefront_product_content(uuid) TO authenticated;
CREATE FUNCTION public.save_staff_storefront_product_content(p_stock_item_id uuid,p_description text,p_specifications jsonb,p_installation_notes text,p_video_url text,p_published boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s jsonb;
BEGIN
 IF NOT coalesce(public.has_staff_role(ARRAY['admin','sales','warehouse']::public.staff_role[]) AND private.staff_module_allowed('crm'),false) THEN RAISE EXCEPTION 'staff role required'; END IF;
 IF jsonb_typeof(p_specifications) IS DISTINCT FROM 'array' OR jsonb_array_length(p_specifications)>16 THEN RAISE EXCEPTION 'maximum 16 specification entries'; END IF;
 FOR s IN SELECT value FROM jsonb_array_elements(p_specifications) LOOP
  IF jsonb_typeof(s) IS DISTINCT FROM 'object' OR jsonb_typeof(s->'label') IS DISTINCT FROM 'string' OR jsonb_typeof(s->'value') IS DISTINCT FROM 'string' OR length(trim(s->>'label')) NOT BETWEEN 1 AND 80 OR length(trim(s->>'value')) NOT BETWEEN 1 AND 160 OR (s-'label'-'value')<>'{}'::jsonb THEN RAISE EXCEPTION 'invalid specification entry'; END IF;
 END LOOP;
 INSERT INTO private.storefront_product_content(stock_item_id,description,specifications,installation_notes,video_url,published)
 VALUES(p_stock_item_id,coalesce(trim(p_description),''),p_specifications,coalesce(trim(p_installation_notes),''),nullif(trim(p_video_url),''),coalesce(p_published,false))
 ON CONFLICT(stock_item_id) DO UPDATE SET description=excluded.description,specifications=excluded.specifications,installation_notes=excluded.installation_notes,video_url=excluded.video_url,published=excluded.published,updated_at=now();
 RETURN p_stock_item_id;
END; $$;
REVOKE ALL ON FUNCTION public.save_staff_storefront_product_content(uuid,text,jsonb,text,text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_staff_storefront_product_content(uuid,text,jsonb,text,text,boolean) TO authenticated;
NOTIFY pgrst,'reload schema';
