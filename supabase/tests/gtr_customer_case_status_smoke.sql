-- Disposable, migrated database: use real POS settlement and case workflows.
DO $$
DECLARE
 owner_id uuid:=gen_random_uuid();
 peer_id uuid:=gen_random_uuid();
 admin_id uuid:='a0000000-0000-4000-8000-000000000001';
 customer uuid;
 warehouse uuid;
 uom uuid;
 retail uuid;
 product uuid;
 cart uuid;
 till uuid;
 commerce uuid;
 invoice uuid;
 source_line uuid;
 request_id uuid;
 retry_id uuid:=gen_random_uuid();
 abandoned_id uuid:=gen_random_uuid();
 requested_lines jsonb;
 claim_id uuid;
 projection jsonb;
BEGIN
 INSERT INTO auth.users(instance_id,id,aud,role,email,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at,confirmation_token,recovery_token,email_change_token_new,email_change)
 SELECT '00000000-0000-0000-0000-000000000000',x,'authenticated','authenticated',x::text||'@case-smoke.invalid',now(),'{"provider":"email","providers":["email"]}','{}',now(),now(),'','','',''
 FROM (VALUES(owner_id),(peer_id)) f(x);
 INSERT INTO public.profiles(id,full_name,is_staff) VALUES(owner_id,'Case owner fixture',false),(peer_id,'Case peer fixture',false)
 ON CONFLICT(id) DO NOTHING;
 INSERT INTO public.customers(display_name,currency,profile_id)
 SELECT 'Case fixture','USD'::public.currency_code,x FROM (VALUES(owner_id),(peer_id)) f(x)
 WHERE NOT EXISTS(SELECT 1 FROM public.customers c WHERE c.profile_id=f.x);
 SELECT id INTO STRICT customer FROM public.customers WHERE profile_id=owner_id;
 SELECT id INTO STRICT warehouse FROM public.warehouses WHERE code='MAIN';
 SELECT id INTO STRICT uom FROM public.uoms WHERE code='EA';
 SELECT id INTO STRICT retail FROM public.price_lists WHERE code='RETAIL';
 PERFORM set_config('request.jwt.claim.sub',admin_id::text,true);
 PERFORM set_config('request.jwt.claim.role','authenticated',true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',admin_id)::text,true);
 INSERT INTO public.stock_items(oem_part_number,description,base_uom_id)
 VALUES('GTR-CASE-CI','Synthetic case part',uom) RETURNING id INTO product;
 INSERT INTO public.price_list_items(price_list_id,stock_item_id,unit_price,core_charge)
 VALUES(retail,product,20,0);
 PERFORM public.post_stock_receipt(warehouse,'Case fixture',jsonb_build_array(jsonb_build_object(
  'stock_item_id',product,'uom_id',uom,'qty',4,'unit_cost',8,'currency','USD','valuation_method','FIFO')));
 cart:=public.create_pos_cart(warehouse,customer,'USD','immediate');
 PERFORM public.add_cart_line(cart,product,uom,2);
 till:=public.open_pos_till_session(warehouse,'case-smoke-tablet',0,'USD');
 PERFORM public.attach_pos_cart_till_session(cart,till);
 commerce:=public.prepare_pos_commerce_checkout_v2(cart,gen_random_uuid(),'20 minutes',NULL,NULL,NULL);
 projection:=public.settle_pos_commerce_tenders(commerce,gen_random_uuid(),jsonb_build_array(jsonb_build_object('tender','cash','amount',40)));
 invoice:=(projection->>'invoice_id')::uuid;
 SELECT id INTO STRICT source_line FROM public.sales_invoice_lines WHERE invoice_id=invoice AND stock_item_id=product AND NOT is_core_charge;
 claim_id:=public.open_warranty_claim(NULL,invoice,NULL,'PRIVATE-WARRANTY-FIXTURE');
 IF has_function_privilege('anon','public.get_gtr_customer_case_status(uuid,text)','EXECUTE')
 OR has_function_privilege('service_role','public.get_gtr_customer_case_status(uuid,text)','EXECUTE')
 OR NOT has_function_privilege('authenticated','public.get_gtr_customer_case_status(uuid,text)','EXECUTE')
 THEN RAISE EXCEPTION 'incorrect case status grants'; END IF;
 PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',owner_id)::text,true);
 SET LOCAL ROLE authenticated;
 requested_lines:=jsonb_build_array(jsonb_build_object('sales_invoice_line_id',source_line,'qty',1));
 request_id:=public.submit_gtr_customer_return(invoice,requested_lines,retry_id);
 IF request_id IS NULL OR public.submit_gtr_customer_return(invoice,requested_lines,retry_id) IS DISTINCT FROM request_id
 OR public.get_gtr_customer_return_write_status(retry_id) IS DISTINCT FROM request_id
 OR public.submit_gtr_customer_return(invoice,jsonb_build_array(jsonb_build_object('sales_invoice_line_id',source_line,'qty',2)),retry_id) IS NOT NULL
 OR public.submit_gtr_customer_return(invoice,requested_lines||requested_lines,gen_random_uuid()) IS NOT NULL
 THEN RAISE EXCEPTION 'return request idempotency or payload binding failed'; END IF;
 IF public.abandon_gtr_customer_return_write(retry_id) IS DISTINCT FROM jsonb_build_object('status','confirmed','case_id',request_id)
 OR public.abandon_gtr_customer_return_write(abandoned_id) IS DISTINCT FROM '{"status":"abandoned"}'::jsonb
 OR public.abandon_gtr_customer_return_write(abandoned_id) IS DISTINCT FROM '{"status":"abandoned"}'::jsonb
 OR public.submit_gtr_customer_return(invoice,requested_lines,abandoned_id) IS NOT NULL
 THEN RAISE EXCEPTION 'return abandonment failed to fence late write or preserve committed receipt'; END IF;
 IF (SELECT count(*) FROM public.list_gtr_customer_cases('return'))<>1
 OR NOT EXISTS(SELECT 1 FROM public.list_gtr_customer_cases('return') WHERE id=request_id AND invoice_id=invoice AND status='requested')
 OR NOT EXISTS(SELECT 1 FROM public.list_gtr_customer_cases('warranty') WHERE id=claim_id AND invoice_id=invoice AND status='open')
 OR EXISTS(SELECT 1 FROM public.list_gtr_customer_cases('return',now(),NULL,25))
 THEN RAISE EXCEPTION 'case history projection or cursor failed'; END IF;
 projection:=public.get_gtr_customer_case_status(request_id,'return');
 IF projection->>'status' IS DISTINCT FROM 'requested' OR projection->>'id' IS DISTINCT FROM request_id::text
 OR (SELECT count(*) FROM jsonb_object_keys(projection))<>4
 OR public.get_gtr_customer_case_status(request_id,'warranty') IS NOT NULL
 OR public.get_gtr_customer_case_status(request_id,'unknown') IS NOT NULL
 THEN RAISE EXCEPTION 'incorrect owner return projection'; END IF;
 projection:=public.get_gtr_customer_case_status(claim_id,'warranty');
 IF projection->>'status' IS DISTINCT FROM 'open' OR projection->>'id' IS DISTINCT FROM claim_id::text
 OR (SELECT count(*) FROM jsonb_object_keys(projection))<>4 OR projection::text LIKE '%PRIVATE-WARRANTY-FIXTURE%'
 THEN RAISE EXCEPTION 'incorrect owner warranty projection'; END IF;
 RESET ROLE;
 IF NOT EXISTS(SELECT 1 FROM public.customer_return_requests WHERE id=request_id AND status='requested' AND credit_note_id IS NULL)
 THEN RAISE EXCEPTION 'customer return request did not remain staged'; END IF;
 PERFORM set_config('request.jwt.claim.sub',peer_id::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',peer_id)::text,true);
 SET LOCAL ROLE authenticated;
 IF public.get_gtr_customer_case_status(request_id,'return') IS NOT NULL OR public.get_gtr_customer_case_status(claim_id,'warranty') IS NOT NULL
 OR public.get_gtr_customer_return_write_status(retry_id) IS NOT NULL
 OR EXISTS(SELECT 1 FROM public.list_gtr_customer_cases('return'))
 OR EXISTS(SELECT 1 FROM public.list_gtr_customer_cases('warranty'))
 THEN RAISE EXCEPTION 'peer case exposed'; END IF;
 RESET ROLE;
 PERFORM set_config('request.jwt.claim.sub',admin_id::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',admin_id)::text,true);
 PERFORM public.review_customer_return(request_id,true,'PRIVATE-RETURN-FIXTURE');
 PERFORM public.reject_warranty_claim(claim_id,'PRIVATE-REJECTION-FIXTURE');
 PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',owner_id)::text,true);
 SET LOCAL ROLE authenticated;
 projection:=public.get_gtr_customer_case_status(request_id,'return');
 IF projection->>'status' IS DISTINCT FROM 'approved' OR projection::text LIKE '%PRIVATE-RETURN-FIXTURE%'
 THEN RAISE EXCEPTION 'return decision not projected safely'; END IF;
 projection:=public.get_gtr_customer_case_status(claim_id,'warranty');
 IF projection->>'status' IS DISTINCT FROM 'rejected' OR projection::text LIKE '%PRIVATE-REJECTION-FIXTURE%'
 THEN RAISE EXCEPTION 'warranty decision not projected safely'; END IF;
 RESET ROLE;
 RAISE NOTICE 'customer case status: real return and warranty decisions, exact owner and minimal projection passed';
END $$;
