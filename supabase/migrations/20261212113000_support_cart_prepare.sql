-- Idempotent cart preparation by public stock UUID. Existing cart permissions,
-- pricing and checkout rules remain authoritative.
CREATE FUNCTION private.verified_gtr_customer() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT u.id FROM auth.users u
  WHERE auth.role()='authenticated' AND auth.uid()=u.id
    AND coalesce(auth.jwt()->>'is_anonymous','false')<>'true'
    AND (u.email_confirmed_at IS NOT NULL OR u.phone_confirmed_at IS NOT NULL)
    AND EXISTS (SELECT 1 FROM public.customers c WHERE c.profile_id=u.id)
$$;
REVOKE ALL ON FUNCTION private.verified_gtr_customer() FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.verified_gtr_waha_link_customer() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT private.verified_gtr_customer()
$$;

CREATE TABLE private.gtr_customer_support_cart_actions (
  actor uuid NOT NULL,
  request_id uuid NOT NULL,
  cart_id uuid NOT NULL,
  product_id uuid NOT NULL,
  line_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(actor,request_id)
);
ALTER TABLE private.gtr_customer_support_cart_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_customer_support_cart_actions FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.add_gtr_support_cart_product(p_cart_id uuid,p_product_id uuid,p_request_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE customer_actor uuid:=private.verified_gtr_customer();
  previous private.gtr_customer_support_cart_actions%ROWTYPE;
  uom uuid;
  new_line uuid;
BEGIN
  IF customer_actor IS NULL OR p_cart_id IS NULL OR p_product_id IS NULL OR p_request_id IS NULL
  THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('gtr-support-cart:'||customer_actor::text||':'||p_request_id::text,0));
  SELECT a.* INTO previous FROM private.gtr_customer_support_cart_actions a
    WHERE a.actor=customer_actor AND a.request_id=p_request_id;
  IF FOUND THEN
    IF previous.cart_id=p_cart_id AND previous.product_id=p_product_id THEN RETURN previous.line_id; END IF;
    RETURN NULL;
  END IF;

  -- This also rejects peer-owned carts before fetching or updating stock.
  PERFORM public._assert_customer_owns_open_cart(p_cart_id);
  SELECT s.base_uom_id INTO uom FROM public.stock_items s
  JOIN LATERAL public.list_public_storefront_products(p_id=>s.id,p_limit=>1) p
    ON p.stock_item_id=s.id AND p.qty_saleable>=1 AND p.unit_price IS NOT NULL
  WHERE s.id=p_product_id;
  IF NOT FOUND OR uom IS NULL THEN RETURN NULL; END IF;

  new_line:=public.add_customer_cart_line(p_cart_id,p_product_id,uom,1);
  IF new_line IS NULL THEN RETURN NULL; END IF;
  INSERT INTO private.gtr_customer_support_cart_actions(actor,request_id,cart_id,product_id,line_id)
  VALUES(customer_actor,p_request_id,p_cart_id,p_product_id,new_line);
  RETURN new_line;
END;
$$;
REVOKE ALL ON FUNCTION public.add_gtr_support_cart_product(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.add_gtr_support_cart_product(uuid,uuid,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
