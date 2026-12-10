-- Disposable seeded CI database only; no provider calls or persistent awards.
BEGIN;
CREATE FUNCTION pg_temp.referral_actor(p_uid uuid,p_role text DEFAULT 'authenticated') RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claim.sub',p_uid::text,true);
 PERFORM set_config('request.jwt.claim.role',p_role,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',p_uid,'role',p_role)::text,true);
END $$;
DO $$
DECLARE
 admin_id uuid:='a0000000-0000-4000-8000-000000000001';
 user_a uuid:=gen_random_uuid(); user_b uuid:=gen_random_uuid();
 cust_a uuid; cust_b uuid; code_a text; claim_id uuid; wh uuid; uom uuid; retail uuid; item uuid; cart uuid; inv uuid;
BEGIN
 IF has_table_privilege('authenticated','private.storefront_referral_claims','SELECT') OR has_function_privilege('anon','public.claim_storefront_referral(text)','EXECUTE') THEN RAISE EXCEPTION 'referral ownership boundary'; END IF;
 SELECT id INTO STRICT retail FROM public.price_lists WHERE code='RETAIL';
 INSERT INTO auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
 VALUES(user_a,'authenticated','authenticated','ref-a-'||user_a||'@smoke.test','{"provider":"email"}','{}',now(),now()),
 (user_b,'authenticated','authenticated','ref-b-'||user_b||'@smoke.test','{"provider":"email"}','{}',now(),now());
 INSERT INTO public.customers(profile_id,display_name,email,price_list_id,phone_e164) VALUES(user_a,'Referral A','ref-a-'||user_a||'@smoke.test',retail,'+263700000091') RETURNING id INTO cust_a;
 INSERT INTO public.customers(profile_id,display_name,email,price_list_id,phone_e164) VALUES(user_b,'Referral B','ref-b-'||user_b||'@smoke.test',retail,'+263700000092') RETURNING id INTO cust_b;
 PERFORM pg_temp.referral_actor(user_a);
 IF public.get_my_storefront_referral()->>'enabled'<>'false' THEN RAISE EXCEPTION 'referral programme must default inactive'; END IF;
 BEGIN
  PERFORM public.save_staff_storefront_referral_settings(true,50,20,10,0);
  RAISE EXCEPTION 'customer could enable referrals';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM pg_temp.referral_actor(admin_id);
 PERFORM public.save_staff_storefront_referral_settings(true,50,20,10,0);
 PERFORM pg_temp.referral_actor(user_a);
 code_a:=public.get_my_storefront_referral()->>'code';
 BEGIN
  PERFORM public.claim_storefront_referral(code_a); RAISE EXCEPTION 'self-referral accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Referral code unavailable' THEN RAISE; END IF; END;
 PERFORM pg_temp.referral_actor(user_b);
 claim_id:=public.claim_storefront_referral(code_a);
 BEGIN
  PERFORM public.claim_storefront_referral(code_a); RAISE EXCEPTION 'duplicate claim accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Referral eligibility unavailable' THEN RAISE; END IF; END;
 BEGIN
  PERFORM public.review_staff_storefront_referral(claim_id,true); RAISE EXCEPTION 'customer award permitted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM pg_temp.referral_actor(admin_id);
 BEGIN
  PERFORM public.review_staff_storefront_referral(claim_id,true); RAISE EXCEPTION 'unpaid referral awarded';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'First paid qualifying invoice is not eligible' THEN RAISE; END IF; END;
 -- Create a posted invoice through the ordinary sale and synthetic settlement APIs.
 SELECT id INTO STRICT wh FROM public.warehouses WHERE code='MAIN';
 SELECT id INTO STRICT uom FROM public.uoms WHERE code='EA';
 INSERT INTO public.stock_items(oem_part_number,description,base_uom_id,reorder_point,reorder_qty) VALUES('REFERRAL-FIXTURE-'||left(user_b::text,8),'Referral fixture',uom,0,1) RETURNING id INTO item;
 INSERT INTO public.price_list_items(price_list_id,stock_item_id,unit_price,core_charge) VALUES(retail,item,40,0);
 PERFORM public.post_stock_receipt(wh,'Referral fixture',jsonb_build_array(jsonb_build_object('stock_item_id',item,'uom_id',uom,'qty',2,'unit_cost',10,'currency','USD','valuation_method','FIFO')));
 cart:=public.create_pos_cart(wh,cust_b,'USD','immediate');
 PERFORM public.add_cart_line(cart,item,uom,1);
 inv:=public.checkout_pos_cart(cart);
 PERFORM pg_temp.referral_actor(user_b);
 PERFORM public.create_customer_paynow_intent(inv,'ecocash','REFERRAL-FIXTURE-PAYNOW',40);
 PERFORM pg_temp.referral_actor(admin_id,'service_role');
 PERFORM public.mark_paynow_settled('REFERRAL-FIXTURE-PAYNOW','referral-fixture-hash','referral-fixture-provider',NULL);
 PERFORM pg_temp.referral_actor(admin_id);
 IF public.review_staff_storefront_referral(claim_id,true)<>'approved' THEN RAISE EXCEPTION 'eligible referral not approved'; END IF;
 IF public.review_staff_storefront_referral(claim_id,true)<>'approved' THEN RAISE EXCEPTION 'approval not idempotent'; END IF;
 IF (SELECT count(*) FROM public.loyalty_ledger WHERE reason='Approved referral '||claim_id)<>2 THEN RAISE EXCEPTION 'incorrect reward ledger count'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.loyalty_ledger WHERE customer_id=cust_a AND points=50 AND reason='Approved referral '||claim_id) OR NOT EXISTS(SELECT 1 FROM public.loyalty_ledger WHERE customer_id=cust_b AND points=20 AND reason='Approved referral '||claim_id) THEN RAISE EXCEPTION 'reward amounts incorrect'; END IF;
END $$;
ROLLBACK;
