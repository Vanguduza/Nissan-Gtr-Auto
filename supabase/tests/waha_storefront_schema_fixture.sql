-- Minimal synthetic dependencies for the production storefront projection.
CREATE TABLE public.warehouses(id integer PRIMARY KEY,is_active boolean,is_quarantine boolean);
CREATE TABLE public.stock_items(id uuid PRIMARY KEY,description text,oem_part_number text,created_at timestamptz,reorder_point numeric);
CREATE TABLE public.stock_levels(stock_item_id uuid,warehouse_id integer,quantity numeric);
CREATE TABLE public.price_lists(id integer PRIMARY KEY,currency text,is_active boolean,is_default boolean,code text);
CREATE TABLE public.price_list_items(stock_item_id uuid,price_list_id integer,unit_price numeric);
CREATE TABLE public.stock_item_shop_merch(stock_item_id uuid,discount_kind text,discount_value numeric,discount_description text);
CREATE TABLE public.part_fitment(oem_part_number text,pnc_code text);
CREATE TABLE public.pnc_categories(pnc_code text,category_name text,subcategory_name text);
CREATE TABLE public.stock_item_images(id integer PRIMARY KEY,stock_item_id uuid,storage_path text,is_primary boolean,sort_order integer);

INSERT INTO public.warehouses VALUES (1,true,false),(2,true,true);
INSERT INTO public.stock_items VALUES
  ('00000000-0000-4000-8000-000000000051','Synthetic oil filter','PRIVATE-OEM-SALEABLE',now(),1),
  ('00000000-0000-4000-8000-000000000052','Quarantined oil filter','PRIVATE-OEM-QUARANTINED',now(),1);
INSERT INTO public.stock_levels VALUES
  ('00000000-0000-4000-8000-000000000051',1,3),
  ('00000000-0000-4000-8000-000000000052',2,5);
INSERT INTO public.price_lists VALUES (1,'USD',true,true,'RETAIL');
INSERT INTO public.price_list_items VALUES
  ('00000000-0000-4000-8000-000000000051',1,14),
  ('00000000-0000-4000-8000-000000000052',1,16);

-- Disposable transaction fixtures for support cart preparation.
ALTER TABLE public.stock_items ADD COLUMN base_uom_id uuid;
UPDATE public.stock_items SET base_uom_id='00000000-0000-4000-8000-000000000085';
CREATE TABLE private.fixture_support_cart (
  id uuid PRIMARY KEY, actor uuid NOT NULL, added integer NOT NULL DEFAULT 0
);
CREATE FUNCTION public._assert_customer_owns_open_cart(p_cart_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM private.fixture_support_cart c WHERE c.id=p_cart_id AND c.actor=auth.uid())
  THEN RAISE insufficient_privilege; END IF;
END;
$$;
CREATE FUNCTION public.add_customer_cart_line(p_cart_id uuid,p_stock_item_id uuid,p_uom_id uuid,p_qty numeric)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM public._assert_customer_owns_open_cart(p_cart_id);
  IF p_qty<>1 OR p_uom_id<>'00000000-0000-4000-8000-000000000085'::uuid
  THEN RAISE EXCEPTION 'Fixture received invalid quantity or unit'; END IF;
  UPDATE private.fixture_support_cart SET added=added+1 WHERE id=p_cart_id;
  RETURN gen_random_uuid();
END;
$$;
