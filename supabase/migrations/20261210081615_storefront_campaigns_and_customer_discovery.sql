-- Scheduled CRM merchandising, privacy-preserving purchase discovery and owned reminders.
CREATE TABLE private.storefront_campaigns (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 80),
 subtitle text NOT NULL DEFAULT '' CHECK (length(subtitle)<=160),
 stock_item_id uuid NOT NULL REFERENCES public.stock_items(id) ON DELETE CASCADE,
 target_model text CHECK(length(target_model)<=80),
 starts_at timestamptz NOT NULL,
 ends_at timestamptz NOT NULL CHECK(ends_at>starts_at),
 display_order integer NOT NULL DEFAULT 0 CHECK(display_order BETWEEN 0 AND 999),
 enabled boolean NOT NULL DEFAULT true
);
ALTER TABLE private.storefront_campaigns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.storefront_campaigns FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.list_storefront_campaigns(p_model text DEFAULT NULL)
RETURNS TABLE(id uuid,title text,subtitle text,stock_item_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT c.id,c.title,c.subtitle,c.stock_item_id FROM private.storefront_campaigns c
 WHERE c.enabled AND now()>=c.starts_at AND now()<c.ends_at
 AND (c.target_model IS NULL OR lower(c.target_model)=lower(left(p_model,80)))
 AND EXISTS(SELECT 1 FROM public.list_public_storefront_products(p_id=>c.stock_item_id,p_limit=>1))
 ORDER BY c.display_order,c.starts_at DESC,c.id LIMIT 8;
$$;
REVOKE ALL ON FUNCTION public.list_storefront_campaigns(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_storefront_campaigns(text) TO anon,authenticated;
CREATE FUNCTION public.list_staff_storefront_campaigns()
RETURNS SETOF private.storefront_campaigns LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT coalesce(public.has_staff_role(ARRAY['admin','sales','warehouse']::public.staff_role[]) AND private.staff_module_allowed('crm'),false) THEN RAISE EXCEPTION 'staff role required'; END IF;
 RETURN QUERY SELECT * FROM private.storefront_campaigns ORDER BY starts_at DESC LIMIT 100;
END; $$;
REVOKE ALL ON FUNCTION public.list_staff_storefront_campaigns() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_staff_storefront_campaigns() TO authenticated;
CREATE FUNCTION public.save_staff_storefront_campaign(p_id uuid,p_title text,p_subtitle text,p_stock_item_id uuid,p_model text,p_start timestamptz,p_end timestamptz,p_order integer,p_enabled boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_id uuid;
BEGIN
 IF NOT coalesce(public.has_staff_role(ARRAY['admin','sales','warehouse']::public.staff_role[]) AND private.staff_module_allowed('crm'),false) THEN RAISE EXCEPTION 'staff role required'; END IF;
 IF p_id IS NOT NULL THEN
  UPDATE private.storefront_campaigns SET title=trim(p_title),subtitle=coalesce(p_subtitle,''),stock_item_id=p_stock_item_id,target_model=nullif(trim(p_model),''),starts_at=p_start,ends_at=p_end,display_order=p_order,enabled=p_enabled WHERE id=p_id RETURNING id INTO v_id;
  IF v_id IS NULL THEN RAISE EXCEPTION 'campaign not found'; END IF;
 ELSE
  INSERT INTO private.storefront_campaigns(title,subtitle,stock_item_id,target_model,starts_at,ends_at,display_order,enabled)
  VALUES(trim(p_title),coalesce(p_subtitle,''),p_stock_item_id,nullif(trim(p_model),''),p_start,p_end,p_order,p_enabled) RETURNING id INTO v_id;
 END IF;
 RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.save_staff_storefront_campaign(uuid,text,text,uuid,text,timestamptz,timestamptz,integer,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_staff_storefront_campaign(uuid,text,text,uuid,text,timestamptz,timestamptz,integer,boolean) TO authenticated;

-- Public aggregate rankings never expose individual orders, counts or customer identifiers.
CREATE FUNCTION public.list_storefront_purchase_suggestions(p_mode text,p_item uuid DEFAULT NULL,p_model text DEFAULT NULL)
RETURNS TABLE(stock_item_id uuid) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_customer uuid;
BEGIN
 IF p_mode='buy_again' THEN
  v_customer:=public._current_customer_id();
  IF v_customer IS NULL THEN RETURN; END IF;
  RETURN QUERY SELECT ranked.item FROM (
   SELECT l.stock_item_id item,max(i.posted_at) last_purchase
   FROM public.sales_invoice_lines l JOIN public.sales_invoices i ON i.id=l.invoice_id
   WHERE i.customer_id=v_customer AND i.status='posted' AND i.doc_type='invoice' AND NOT l.is_core_charge AND l.kit_line_kind IS DISTINCT FROM 'component'
   GROUP BY l.stock_item_id ORDER BY last_purchase DESC LIMIT 24
  ) ranked WHERE EXISTS(SELECT 1 FROM public.list_public_storefront_products(p_id=>ranked.item,p_limit=>1)) ORDER BY ranked.last_purchase DESC, ranked.item LIMIT 12;
 ELSIF p_mode='together' AND p_item IS NOT NULL THEN
  RETURN QUERY SELECT ranked.item FROM (
   SELECT l.stock_item_id item,count(DISTINCT i.customer_id) buyers,count(DISTINCT i.id) orders
   FROM public.sales_invoice_lines l JOIN public.sales_invoices i ON i.id=l.invoice_id
   WHERE i.status='posted' AND i.doc_type='invoice' AND i.posted_at>=now()-interval '365 days'
   AND NOT l.is_core_charge AND l.stock_item_id<>p_item AND l.kit_line_kind IS DISTINCT FROM 'component'
   AND EXISTS(SELECT 1 FROM public.sales_invoice_lines x WHERE x.invoice_id=i.id AND x.stock_item_id=p_item AND NOT x.is_core_charge)
   GROUP BY l.stock_item_id HAVING count(DISTINCT i.customer_id)>=3 ORDER BY orders DESC,item LIMIT 24
  ) ranked WHERE EXISTS(SELECT 1 FROM public.list_public_storefront_products(p_id=>ranked.item,p_limit=>1)) ORDER BY ranked.orders DESC, ranked.item LIMIT 8;
 ELSIF p_mode='popular_model' AND length(trim(p_model)) BETWEEN 1 AND 80 THEN
  RETURN QUERY SELECT ranked.item FROM (
   SELECT l.stock_item_id item,count(DISTINCT i.id) orders
   FROM public.sales_invoice_lines l JOIN public.sales_invoices i ON i.id=l.invoice_id
   WHERE i.status='posted' AND i.doc_type='invoice' AND i.posted_at>=now()-interval '365 days'
   AND lower(trim(i.vehicle_model_name))=lower(trim(p_model)) AND NOT l.is_core_charge AND l.kit_line_kind IS DISTINCT FROM 'component'
   GROUP BY l.stock_item_id HAVING count(DISTINCT i.customer_id)>=3 ORDER BY orders DESC,item LIMIT 24
  ) ranked WHERE EXISTS(SELECT 1 FROM public.list_public_storefront_products(p_id=>ranked.item,p_limit=>1)) ORDER BY ranked.orders DESC, ranked.item LIMIT 12;
 END IF;
END; $$;
REVOKE ALL ON FUNCTION public.list_storefront_purchase_suggestions(text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_storefront_purchase_suggestions(text,uuid,text) TO anon,authenticated;

CREATE TABLE public.customer_service_reminders(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),customer_id uuid NOT NULL DEFAULT public._current_customer_id() REFERENCES public.customers(id) ON DELETE CASCADE,
 title text NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 100),
 due_date date NOT NULL,completed boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.customer_service_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_service_reminders FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT(title,due_date),UPDATE(title,due_date,completed),DELETE ON public.customer_service_reminders TO authenticated;
CREATE POLICY customer_owns_service_reminders ON public.customer_service_reminders TO authenticated USING(customer_id=public._current_customer_id()) WITH CHECK(customer_id=public._current_customer_id());
CREATE TABLE public.customer_price_watches(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),customer_id uuid NOT NULL DEFAULT public._current_customer_id() REFERENCES public.customers(id) ON DELETE CASCADE,
 stock_item_id uuid NOT NULL REFERENCES public.stock_items(id) ON DELETE CASCADE,
 target_usd numeric(12,2) NOT NULL CHECK(target_usd>0),
 UNIQUE(customer_id,stock_item_id)
);
ALTER TABLE public.customer_price_watches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_price_watches FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT(stock_item_id,target_usd),UPDATE(target_usd),DELETE ON public.customer_price_watches TO authenticated;
CREATE POLICY customer_owns_price_watches ON public.customer_price_watches TO authenticated USING(customer_id=public._current_customer_id()) WITH CHECK(customer_id=public._current_customer_id());
CREATE FUNCTION public.list_customer_price_watch_status()
RETURNS TABLE(id uuid,stock_item_id uuid,title text,target_usd numeric,current_usd numeric,triggered boolean) LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT w.id,w.stock_item_id,coalesce(p.title,'Part unavailable'),w.target_usd,
 CASE WHEN p.discount_kind='percent' THEN round(p.unit_price*(1-least(greatest(p.discount_value,0),100)/100),2)
 WHEN p.discount_kind='amount' THEN greatest(0,p.unit_price-greatest(p.discount_value,0)) ELSE p.unit_price END,
 coalesce((CASE WHEN p.discount_kind='percent' THEN round(p.unit_price*(1-least(greatest(p.discount_value,0),100)/100),2)
 WHEN p.discount_kind='amount' THEN greatest(0,p.unit_price-greatest(p.discount_value,0)) ELSE p.unit_price END)<=w.target_usd,false)
 FROM public.customer_price_watches w LEFT JOIN LATERAL public.list_public_storefront_products(p_id=>w.stock_item_id,p_limit=>1) p ON true
 WHERE w.customer_id=public._current_customer_id() ORDER BY w.id LIMIT 100;
$$;
REVOKE ALL ON FUNCTION public.list_customer_price_watch_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_customer_price_watch_status() TO authenticated;
NOTIFY pgrst,'reload schema';
