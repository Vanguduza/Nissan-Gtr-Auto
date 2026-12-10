-- Anonymous storefront is intentionally a public, read-only retail projection.
-- The existing protected inventory, price lists, customers and staff-only EPC
-- remain protected. Like the existing public home rails, this bounded RPC
-- reveals only priced, saleable products; no OEM, cost, warehouse or user data.
CREATE FUNCTION public.list_public_storefront_products(
  p_id uuid DEFAULT NULL,
  p_query text DEFAULT NULL,
  p_category_needles text[] DEFAULT ARRAY[]::text[],
  p_sort text DEFAULT 'name',
  p_min_usd numeric DEFAULT NULL,
  p_max_usd numeric DEFAULT NULL,
  p_limit integer DEFAULT 60
)
RETURNS TABLE (
  stock_item_id uuid, title text, qty_saleable numeric,
  unit_price numeric, currency text, created_at timestamptz,
  reorder_point numeric, category text, discount_kind text,
  discount_value numeric, discount_description text, image_paths text[]
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  WITH saleable AS (
    SELECT sl.stock_item_id, sum(sl.quantity)::numeric qty
    FROM public.stock_levels sl JOIN public.warehouses w ON w.id = sl.warehouse_id
    WHERE w.is_active AND NOT w.is_quarantine
    GROUP BY sl.stock_item_id HAVING sum(sl.quantity) > 0
  ), retail AS (
    SELECT DISTINCT ON (pli.stock_item_id) pli.stock_item_id, pli.unit_price, pl.currency::text currency
    FROM public.price_list_items pli JOIN public.price_lists pl ON pl.id = pli.price_list_id
    WHERE pl.is_active AND (pl.is_default OR pl.code = 'RETAIL') AND pli.unit_price > 0 AND pl.currency::text = 'USD'
    ORDER BY pli.stock_item_id, pl.is_default DESC, pl.code, pl.id
  ), base AS (
    SELECT si.id, CASE WHEN trim(coalesce(si.description,'')) = '' OR lower(trim(si.description)) = lower(trim(si.oem_part_number)) THEN 'Nissan part' ELSE trim(si.description) END::text title,
      s.qty, r.unit_price, r.currency, si.created_at, si.reorder_point,
      COALESCE(m.discount_kind, 'none')::text discount_kind,
      COALESCE(m.discount_value,0)::numeric discount_value, m.discount_description,
      CASE WHEN m.discount_kind = 'percent' THEN r.unit_price * (1 - least(greatest(m.discount_value,0),100)/100)
        WHEN m.discount_kind = 'amount' THEN greatest(0,r.unit_price - greatest(m.discount_value,0))
        ELSE r.unit_price END effective_price,
      (SELECT min(pc.category_name)::text FROM public.part_fitment pf
       JOIN public.pnc_categories pc ON pc.pnc_code=pf.pnc_code
       WHERE pf.oem_part_number=si.oem_part_number) category
    FROM public.stock_items si
    JOIN saleable s ON s.stock_item_id=si.id JOIN retail r ON r.stock_item_id=si.id
    LEFT JOIN public.stock_item_shop_merch m ON m.stock_item_id=si.id
    WHERE (p_id IS NULL OR si.id=p_id)
      AND (nullif(trim(p_query),'') IS NULL
        OR strpos(lower(coalesce(si.description,'')), lower(left(trim(p_query),120))) > 0)
      AND (coalesce(cardinality(p_category_needles),0)=0 OR EXISTS (
        SELECT 1 FROM unnest(p_category_needles[1:32]) AS n(needle)
        WHERE length(trim(n.needle)) BETWEEN 1 AND 80
          AND strpos(lower(coalesce(si.description,'')),lower(trim(n.needle))) > 0
      ) OR EXISTS (
        SELECT 1 FROM public.part_fitment pf JOIN public.pnc_categories pc ON pc.pnc_code=pf.pnc_code
        CROSS JOIN LATERAL unnest(p_category_needles[1:32]) AS n(needle)
        WHERE pf.oem_part_number=si.oem_part_number AND length(trim(n.needle)) BETWEEN 1 AND 80
          AND (strpos(lower(coalesce(pc.category_name,'')),lower(trim(n.needle))) > 0
            OR strpos(lower(coalesce(pc.subcategory_name,'')),lower(trim(n.needle))) > 0)
      ))
  ), selected AS (
    SELECT b.* FROM base b
    WHERE b.effective_price > 0
      AND (p_min_usd IS NULL OR b.effective_price >= p_min_usd)
      AND (p_max_usd IS NULL OR b.effective_price <= p_max_usd)
    ORDER BY
      CASE WHEN p_sort='newest' THEN b.created_at END DESC NULLS LAST,
      CASE WHEN p_sort='movers' THEN b.qty END DESC NULLS LAST,
      CASE WHEN p_sort='price_asc' THEN b.effective_price END ASC NULLS LAST,
      CASE WHEN p_sort='price_desc' THEN b.effective_price END DESC NULLS LAST,
      b.title, b.id
    LIMIT least(greatest(coalesce(p_limit,60),1),100)
  )
  SELECT b.id,b.title,b.qty,b.unit_price,b.currency,b.created_at,b.reorder_point,b.category,
    b.discount_kind,b.discount_value,b.discount_description,
    ARRAY(SELECT i.storage_path::text FROM public.stock_item_images i
      WHERE i.stock_item_id=b.id ORDER BY i.is_primary DESC,i.sort_order,i.id LIMIT 6)
  FROM selected b;
$$;
REVOKE ALL ON FUNCTION public.list_public_storefront_products(uuid,text,text[],text,numeric,numeric,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_public_storefront_products(uuid,text,text[],text,numeric,numeric,integer) TO anon,authenticated;
COMMENT ON FUNCTION public.list_public_storefront_products(uuid,text,text[],text,numeric,numeric,integer) IS
  'Bounded public retail projection, only saleable in-stock priced items. No raw inventory, OEM, supplier, cost, customer or staff data.';
NOTIFY pgrst, 'reload schema';
