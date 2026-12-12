-- Full migrated schema: prove checkout ownership and idempotency using real cart functions.
BEGIN;
DO $$
DECLARE
  owner_id uuid:='e1200000-0000-4000-8000-000000000001';
  peer_id uuid:='e1200000-0000-4000-8000-000000000002';
  fixture_admin uuid:='a0000000-0000-4000-8000-000000000001';
  warehouse uuid;
  uom uuid;
  retail uuid;
  product uuid;
  cart uuid;
  action uuid:=gen_random_uuid();
  line uuid;
BEGIN
  INSERT INTO auth.users (
    instance_id,id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at,
    confirmation_token,recovery_token,email_change_token_new,email_change
  )
  SELECT '00000000-0000-0000-0000-000000000000',id,'authenticated','authenticated',email,now(),
    '{"provider":"email","providers":["email"]}','{}',now(),now(),'','','',''
  FROM (VALUES (owner_id,'support-owned@gtr.local'),(peer_id,'support-peer@gtr.local')) fixture(id,email);
  INSERT INTO public.profiles(id,full_name,is_staff) VALUES
    (owner_id,'Support fixture owner',false),(peer_id,'Support fixture peer',false)
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.customers(display_name,currency,profile_id)
  SELECT 'Support cart fixture','USD'::public.currency_code,fixture.id FROM (VALUES(owner_id),(peer_id)) fixture(id)
  WHERE NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.profile_id=fixture.id);

  PERFORM set_config('request.jwt.claim.sub',fixture_admin::text,true);
  PERFORM set_config('request.jwt.claim.role','authenticated',true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',fixture_admin)::text,true);
  SELECT id INTO STRICT warehouse FROM public.warehouses WHERE code='MAIN';
  SELECT id INTO STRICT uom FROM public.uoms WHERE code='EA';
  SELECT id INTO STRICT retail FROM public.price_lists WHERE code='RETAIL';
  INSERT INTO public.stock_items(oem_part_number,description,base_uom_id,reorder_point,reorder_qty)
  VALUES('GTR-SUPPORT-CART-CI','Synthetic support item',uom,5,10) RETURNING id INTO product;
  INSERT INTO public.price_list_items(price_list_id,stock_item_id,unit_price,core_charge)
  VALUES(retail,product,20,0);
  PERFORM public.post_stock_receipt(warehouse,'Support cart fixture',jsonb_build_array(
    jsonb_build_object('stock_item_id',product,'uom_id',uom,'qty',4,'unit_cost',8,'currency','USD','valuation_method','FIFO')
  ));

  PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',owner_id)::text,true);
  cart:=public.create_customer_cart(warehouse,'USD','immediate',1);
  line:=public.add_gtr_support_cart_product(cart,product,action);
  IF line IS NULL OR public.add_gtr_support_cart_product(cart,product,action) IS DISTINCT FROM line
      OR (SELECT qty_base FROM public.pos_cart_lines WHERE id=line AND cart_id=cart) IS DISTINCT FROM 1::numeric
  THEN RAISE EXCEPTION 'Owned support action failed or re-added the item'; END IF;

  PERFORM set_config('request.jwt.claim.sub',peer_id::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',peer_id)::text,true);
  BEGIN
    PERFORM public.add_gtr_support_cart_product(cart,product,action);
    RAISE EXCEPTION 'smoke fail: peer support cart action was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'smoke fail:%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'support cart accepted exactly one owned line and denied a peer';
END $$;
ROLLBACK;
