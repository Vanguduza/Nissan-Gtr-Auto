-- The assistant prepares an expiring, owner-scoped proposal before a second,
-- explicit customer click. Ordinary storefront cart APIs remain unchanged.
CREATE TABLE private.gtr_support_cart_proposals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor uuid NOT NULL,
 request_id uuid NOT NULL,
 cart_id uuid NOT NULL,
 product_id uuid NOT NULL,
 uom_id uuid NOT NULL,
 title text NOT NULL,
 currency public.currency_code NOT NULL,
 unit_price numeric(18,4) NOT NULL CHECK (unit_price > 0),
 core_charge numeric(18,4) NOT NULL CHECK (core_charge >= 0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL,
 confirmed_at timestamptz,
 line_id uuid,
 invalidated_at timestamptz,
 UNIQUE(actor,request_id),
 CHECK ((confirmed_at IS NULL) = (line_id IS NULL)),
 CHECK (confirmed_at IS NULL OR invalidated_at IS NULL),
 CHECK (expires_at > created_at)
);
CREATE INDEX gtr_support_cart_proposals_actor_expiry ON private.gtr_support_cart_proposals(actor,expires_at);
ALTER TABLE private.gtr_support_cart_proposals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_support_cart_proposals FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.gtr_support_cart_proposal_view(p private.gtr_support_cart_proposals)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT jsonb_build_object('proposal_id',p.id,'cart_id',p.cart_id,'product_id',p.product_id,
   'title',p.title,'quantity',1,'currency',p.currency,'unit_price',p.unit_price,
   'core_charge',p.core_charge,'subtotal',round(p.unit_price,2)+round(p.core_charge,2),
   'expires_at',p.expires_at)
$$;
REVOKE ALL ON FUNCTION private.gtr_support_cart_proposal_view(private.gtr_support_cart_proposals) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.prepare_gtr_support_cart_proposal(p_cart_id uuid,p_product_id uuid,p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid:=private.verified_gtr_customer();
  v_cart public.pos_carts%ROWTYPE;
  v_proposal private.gtr_support_cart_proposals%ROWTYPE;
  v_product record;
  v_price record;
  v_now timestamptz;
BEGIN
 IF v_actor IS NULL OR p_cart_id IS NULL OR p_product_id IS NULL OR p_request_id IS NULL THEN RETURN NULL; END IF;
 -- Serialize proposal creation per actor, including the bounded pending cap.
 PERFORM pg_advisory_xact_lock(hashtextextended('gtr-support-proposal:'||v_actor::text,0));
 SELECT p.* INTO v_proposal FROM private.gtr_support_cart_proposals p
 WHERE p.actor=v_actor AND p.request_id=p_request_id;
 IF FOUND THEN
   IF v_proposal.cart_id=p_cart_id AND v_proposal.product_id=p_product_id
    AND v_proposal.confirmed_at IS NULL AND v_proposal.invalidated_at IS NULL
    AND v_proposal.expires_at>clock_timestamp()
   THEN
     PERFORM public._assert_customer_owns_open_cart(p_cart_id);
     RETURN private.gtr_support_cart_proposal_view(v_proposal);
   END IF;
   RETURN NULL;
 END IF;
 PERFORM public._assert_customer_owns_open_cart(p_cart_id);
 SELECT c.* INTO v_cart FROM public.pos_carts c WHERE c.id=p_cart_id FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM public._assert_customer_owns_open_cart(p_cart_id);
 SELECT s.base_uom_id,p.title INTO v_product FROM public.stock_items s
 JOIN LATERAL public.list_public_storefront_products(p_id=>s.id,p_limit=>1) p
 ON p.stock_item_id=s.id AND p.qty_saleable>=1 AND p.unit_price IS NOT NULL
 WHERE s.id=p_product_id;
 IF NOT FOUND OR v_product.base_uom_id IS NULL THEN RETURN NULL; END IF;
 SELECT r.* INTO v_price FROM public.resolve_item_price(v_cart.customer_id,p_product_id) r;
 IF NOT FOUND OR v_price.currency IS DISTINCT FROM v_cart.currency
 OR v_price.unit_price IS NULL OR v_price.unit_price<=0
 OR coalesce(v_price.core_charge,0)<0
 OR v_price.unit_price::text IN ('NaN','Infinity','-Infinity')
 OR coalesce(v_price.core_charge,0)::text IN ('NaN','Infinity','-Infinity')
 THEN RETURN NULL; END IF;
 v_now:=clock_timestamp();
 IF (SELECT count(*) FROM private.gtr_support_cart_proposals p WHERE p.actor=v_actor
     AND p.created_at>=v_now-interval '24 hours')>=60
 OR (SELECT count(*) FROM private.gtr_support_cart_proposals p WHERE p.actor=v_actor
     AND p.confirmed_at IS NULL AND p.invalidated_at IS NULL AND p.expires_at>v_now)>=12
 THEN RETURN NULL; END IF;
 INSERT INTO private.gtr_support_cart_proposals(actor,request_id,cart_id,product_id,uom_id,title,currency,unit_price,core_charge,created_at,expires_at)
 VALUES(v_actor,p_request_id,p_cart_id,p_product_id,v_product.base_uom_id,left(v_product.title,150),
   v_cart.currency,v_price.unit_price,coalesce(v_price.core_charge,0),v_now,v_now+interval '5 minutes')
 RETURNING * INTO v_proposal;
 RETURN private.gtr_support_cart_proposal_view(v_proposal);
END;
$$;

CREATE FUNCTION public.confirm_gtr_support_cart_proposal(p_proposal_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid:=private.verified_gtr_customer();
 v_proposal private.gtr_support_cart_proposals%ROWTYPE;
 v_cart public.pos_carts%ROWTYPE;
 v_line uuid;
 v_core_count integer;
 v_core numeric;
BEGIN
 IF v_actor IS NULL OR p_proposal_id IS NULL THEN RETURN NULL; END IF;
 SELECT p.* INTO v_proposal FROM private.gtr_support_cart_proposals p
 WHERE p.id=p_proposal_id AND p.actor=v_actor FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF v_proposal.confirmed_at IS NOT NULL THEN
   RETURN jsonb_build_object('status','confirmed','line_id',v_proposal.line_id);
 END IF;
 IF v_proposal.invalidated_at IS NOT NULL OR v_proposal.expires_at<=clock_timestamp()
 THEN RETURN jsonb_build_object('status','refresh_required'); END IF;
 PERFORM public._assert_customer_owns_open_cart(v_proposal.cart_id);
 SELECT c.* INTO v_cart FROM public.pos_carts c WHERE c.id=v_proposal.cart_id FOR UPDATE;
 PERFORM public._assert_customer_owns_open_cart(v_proposal.cart_id);
 IF v_cart.currency IS DISTINCT FROM v_proposal.currency
 OR v_proposal.expires_at<=clock_timestamp() THEN
   UPDATE private.gtr_support_cart_proposals SET invalidated_at=clock_timestamp() WHERE id=v_proposal.id;
   RETURN jsonb_build_object('status','refresh_required');
 END IF;
 BEGIN
   -- Keep the original cart authority and stock checks. A price or core charge
   -- change rolls back both the cart write and its idempotency ledger entry.
   v_line:=public.add_gtr_support_cart_product(v_proposal.cart_id,v_proposal.product_id,v_proposal.id);
   IF v_line IS NULL OR NOT EXISTS (
     SELECT 1 FROM public.pos_cart_lines l WHERE l.id=v_line AND l.cart_id=v_proposal.cart_id
     AND l.stock_item_id=v_proposal.product_id AND l.uom_id=v_proposal.uom_id
     AND l.qty=1 AND l.qty_base=1 AND NOT l.is_core_charge
     AND l.unit_price=v_proposal.unit_price AND l.line_total=round(v_proposal.unit_price,2)
   ) THEN RAISE SQLSTATE 'GT001' USING MESSAGE='Cart proposal no longer matches'; END IF;
   SELECT count(*)::integer,coalesce(sum(l.line_total),0) INTO v_core_count,v_core
   FROM public.pos_cart_lines l WHERE l.cart_id=v_proposal.cart_id AND l.parent_line_id=v_line AND l.is_core_charge;
   IF v_core_count<>(CASE WHEN v_proposal.core_charge>0 THEN 1 ELSE 0 END)
   OR v_core<>round(v_proposal.core_charge,2)
   OR EXISTS(SELECT 1 FROM public.pos_cart_lines l WHERE l.cart_id=v_proposal.cart_id AND l.parent_line_id=v_line
      AND l.is_core_charge AND (l.unit_price<>v_proposal.core_charge OR l.qty<>1))
   OR v_proposal.expires_at<=clock_timestamp()
   THEN RAISE SQLSTATE 'GT001' USING MESSAGE='Cart proposal no longer matches'; END IF;
 EXCEPTION WHEN SQLSTATE 'GT001' THEN
   UPDATE private.gtr_support_cart_proposals SET invalidated_at=clock_timestamp() WHERE id=v_proposal.id;
   RETURN jsonb_build_object('status','refresh_required');
 END;
 UPDATE private.gtr_support_cart_proposals SET confirmed_at=clock_timestamp(),line_id=v_line WHERE id=v_proposal.id;
 RETURN jsonb_build_object('status','confirmed','line_id',v_line);
END;
$$;
REVOKE ALL ON FUNCTION public.prepare_gtr_support_cart_proposal(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.confirm_gtr_support_cart_proposal(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.prepare_gtr_support_cart_proposal(uuid,uuid,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_gtr_support_cart_proposal(uuid) TO authenticated;
-- The new assistant lane is the only authenticated entry to this support-specific helper.
-- Ordinary customer cart APIs are unchanged.
REVOKE EXECUTE ON FUNCTION public.add_gtr_support_cart_product(uuid,uuid,uuid) FROM authenticated;
NOTIFY pgrst,'reload schema';
