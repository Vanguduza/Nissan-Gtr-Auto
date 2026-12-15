-- Full migrated schema: prove cart authority and verify staff issuance using real POS functions.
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
  proposal jsonb;
  proposal_id uuid;
  drift_id uuid;
  core_drift_id uuid;
  expired_id uuid;
  confirm_result jsonb;

  quote uuid;
  pdf_data jsonb;
  outcome jsonb;
  owner_thread uuid;
  other_owner_thread uuid;
  peer_thread uuid;
  validity date := current_date + 7;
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
  IF has_function_privilege('anon','public.prepare_gtr_support_cart_proposal(uuid,uuid,uuid)','EXECUTE')
    OR has_function_privilege('service_role','public.confirm_gtr_support_cart_proposal(uuid)','EXECUTE')
    OR has_function_privilege('authenticated','public.add_gtr_support_cart_product(uuid,uuid,uuid)','EXECUTE')
    OR has_table_privilege('authenticated','private.gtr_support_cart_proposals','SELECT')
    OR NOT has_function_privilege('authenticated','public.prepare_gtr_support_cart_proposal(uuid,uuid,uuid)','EXECUTE')
    OR NOT has_function_privilege('authenticated','public.confirm_gtr_support_cart_proposal(uuid)','EXECUTE')
  THEN RAISE EXCEPTION 'Incorrect proposal grants'; END IF;
  proposal:=public.prepare_gtr_support_cart_proposal(cart,product,action);
  proposal_id:=(proposal->>'proposal_id')::uuid;
  IF proposal_id IS NULL OR proposal IS DISTINCT FROM public.prepare_gtr_support_cart_proposal(cart,product,action)
    OR (proposal->>'quantity')::integer IS DISTINCT FROM 1
    OR (proposal->>'unit_price')::numeric IS DISTINCT FROM 20
    OR (proposal->>'subtotal')::numeric IS DISTINCT FROM 20
    OR proposal->>'currency' IS DISTINCT FROM 'USD'
    OR (proposal->>'expires_at')::timestamptz<=clock_timestamp()
    OR EXISTS (SELECT 1 FROM public.pos_cart_lines WHERE cart_id=cart)
  THEN RAISE EXCEPTION 'Proposal preparation changed cart or did not bind authoritative terms'; END IF;
  PERFORM set_config('request.jwt.claim.sub',peer_id::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',peer_id)::text,true);
  IF public.confirm_gtr_support_cart_proposal(proposal_id) IS NOT NULL
  THEN RAISE EXCEPTION 'Peer confirmed proposal'; END IF;
  PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',owner_id)::text,true);
  confirm_result:=public.confirm_gtr_support_cart_proposal(proposal_id);
  line:=(confirm_result->>'line_id')::uuid;
  IF line IS NULL OR confirm_result->>'status' IS DISTINCT FROM 'confirmed'
    OR public.confirm_gtr_support_cart_proposal(proposal_id) IS DISTINCT FROM confirm_result
    OR (SELECT qty_base FROM public.pos_cart_lines WHERE id=line AND cart_id=cart) IS DISTINCT FROM 1::numeric
    OR (SELECT count(*) FROM public.pos_cart_lines WHERE cart_id=cart)<>1
  THEN RAISE EXCEPTION 'Owned support action failed or re-added the item'; END IF;

  -- Expiry cannot create another line. Exact confirmation replay is still a receipt.
  expired_id:=(public.prepare_gtr_support_cart_proposal(cart,product,gen_random_uuid())->>'proposal_id')::uuid;
  UPDATE private.gtr_support_cart_proposals SET created_at=clock_timestamp()-interval '10 minutes',
    expires_at=clock_timestamp()-interval '5 minutes' WHERE id=expired_id;
  IF expired_id IS NULL OR public.confirm_gtr_support_cart_proposal(expired_id) IS DISTINCT FROM '{"status":"refresh_required"}'::jsonb
    OR (SELECT count(*) FROM public.pos_cart_lines WHERE cart_id=cart)<>1
  THEN RAISE EXCEPTION 'Expired proposal mutated cart'; END IF;
  drift_id:=(public.prepare_gtr_support_cart_proposal(cart,product,gen_random_uuid())->>'proposal_id')::uuid;
  UPDATE public.price_list_items SET unit_price=21,core_charge=2 WHERE price_list_id=retail AND stock_item_id=product;
  IF drift_id IS NULL OR public.confirm_gtr_support_cart_proposal(drift_id) IS DISTINCT FROM '{"status":"refresh_required"}'::jsonb
    OR (SELECT count(*) FROM public.pos_cart_lines WHERE cart_id=cart)<>1
    OR EXISTS(SELECT 1 FROM private.gtr_customer_support_cart_actions WHERE actor=owner_id AND request_id=drift_id)
  THEN RAISE EXCEPTION 'Changed price proposal was not rolled back'; END IF;
  UPDATE public.price_list_items SET unit_price=20,core_charge=0 WHERE price_list_id=retail AND stock_item_id=product;
  IF public.confirm_gtr_support_cart_proposal(drift_id) IS DISTINCT FROM '{"status":"refresh_required"}'::jsonb
  THEN RAISE EXCEPTION 'Invalidated proposal was revived'; END IF;
  core_drift_id:=(public.prepare_gtr_support_cart_proposal(cart,product,gen_random_uuid())->>'proposal_id')::uuid;
  UPDATE public.price_list_items SET core_charge=2 WHERE price_list_id=retail AND stock_item_id=product;
  IF core_drift_id IS NULL OR public.confirm_gtr_support_cart_proposal(core_drift_id) IS DISTINCT FROM '{"status":"refresh_required"}'::jsonb
    OR (SELECT count(*) FROM public.pos_cart_lines WHERE cart_id=cart)<>1
    OR EXISTS(SELECT 1 FROM private.gtr_customer_support_cart_actions WHERE actor=owner_id AND request_id=core_drift_id)
  THEN RAISE EXCEPTION 'Changed core charge was not rolled back'; END IF;
  UPDATE public.price_list_items SET core_charge=0 WHERE price_list_id=retail AND stock_item_id=product;
  UPDATE private.gtr_support_cart_proposals SET created_at=clock_timestamp()-interval '10 minutes',
    expires_at=clock_timestamp()-interval '5 minutes' WHERE id=proposal_id;
  IF public.confirm_gtr_support_cart_proposal(proposal_id) IS DISTINCT FROM confirm_result
    OR (SELECT count(*) FROM public.pos_cart_lines WHERE cart_id=cart)<>1
  THEN RAISE EXCEPTION 'Committed proposal receipt lost after expiry'; END IF;

  RAISE NOTICE 'proposal confirmation binds owner, price, expiry and idempotency';

  BEGIN
    PERFORM public.create_pos_quotation_from_cart(cart,validity,NULL);
    RAISE EXCEPTION 'smoke fail: customer issued a quotation from their own cart';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'sales, warehouse, or admin role required' THEN RAISE; END IF;
  END;

  PERFORM set_config('request.jwt.claim.sub',peer_id::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',peer_id)::text,true);
  BEGIN
    PERFORM public.prepare_gtr_support_cart_proposal(cart,product,action);
    RAISE EXCEPTION 'smoke fail: peer support cart action was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'smoke fail:%' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'support cart accepted exactly one owned line and denied a peer';

  PERFORM set_config('request.jwt.claim.sub',fixture_admin::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',fixture_admin)::text,true);
  quote:=public.create_pos_quotation_from_cart(cart,validity,'PRIVATE-QUOTE-NOTE');
  IF NOT EXISTS (
    SELECT 1 FROM public.pos_quotations q
    JOIN public.pos_carts c ON c.id=q.source_cart_id
    JOIN public.customers customer ON customer.id=q.customer_id
    WHERE q.id=quote AND c.id=cart AND customer.profile_id=owner_id
      AND q.created_by=fixture_admin AND q.status='issued'
      AND q.valid_until=validity AND q.currency=c.currency AND c.status='open'
  ) THEN RAISE EXCEPTION 'Staff quotation did not preserve ownership, validity, currency, or open cart'; END IF;
  IF (SELECT count(*) FROM public.pos_quotation_lines WHERE quotation_id=quote) <> 1
     OR NOT EXISTS (
       SELECT 1 FROM public.pos_quotation_lines ql
       JOIN public.pos_cart_lines cl ON cl.id=line
       WHERE ql.quotation_id=quote AND ql.stock_item_id=product
         AND ql.qty_base=cl.qty_base AND ql.unit_price=cl.unit_price AND ql.line_total=cl.line_total
     )
  THEN RAISE EXCEPTION 'Staff quotation did not preserve the verified cart line'; END IF;
  pdf_data := public.get_pos_quotation_document(quote);
  IF pdf_data->>'validUntil' IS DISTINCT FROM validity::text
      OR pdf_data->>'currency' IS DISTINCT FROM 'USD'
      OR pdf_data->>'total' IS DISTINCT FROM (SELECT round(line_total,2)::text FROM public.pos_cart_lines WHERE id=line)
      OR jsonb_array_length(pdf_data->'lines') <> 1
      OR pdf_data->'lines'->0->>'quantity' IS DISTINCT FROM '1'
      OR pdf_data::text LIKE '%PRIVATE-QUOTE-NOTE%'
  THEN RAISE EXCEPTION 'Quotation PDF projection lost authoritative values or exposed private notes'; END IF;

  PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',owner_id)::text,true);
  BEGIN
    PERFORM public.get_pos_quotation_document(quote);
    RAISE EXCEPTION 'smoke fail: customer resolved the staff quotation document';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  IF public.get_my_gtr_shared_quotation(quote) IS NOT NULL THEN
    RAISE EXCEPTION 'Unshared document was visible to its owner';
  END IF;
  BEGIN
    PERFORM public.set_gtr_quotation_account_access(quote,true);
    RAISE EXCEPTION 'Customer was allowed to share their quotation';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  PERFORM set_config('request.jwt.claim.sub',fixture_admin::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',fixture_admin)::text,true);
  IF public.set_gtr_quotation_account_access(quote,true) IS DISTINCT FROM true
    OR public.set_gtr_quotation_account_access(quote,true) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Staff could not share the quotation idempotently'; END IF;

  PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',owner_id)::text,true);
  IF public.get_my_gtr_shared_quotation(quote) IS DISTINCT FROM pdf_data
    OR NOT EXISTS (SELECT 1 FROM public.list_my_gtr_shared_quotations() q WHERE q.id=quote)
  THEN RAISE EXCEPTION 'Owner did not receive the exact shared PDF projection'; END IF;

  PERFORM set_config('request.jwt.claim.sub',peer_id::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',peer_id)::text,true);
  IF public.get_my_gtr_shared_quotation(quote) IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.list_my_gtr_shared_quotations() q WHERE q.id=quote)
  THEN RAISE EXCEPTION 'Peer could read the shared document'; END IF;

  PERFORM set_config('request.jwt.claim.sub',fixture_admin::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',fixture_admin)::text,true);
  IF public.set_gtr_quotation_account_access(quote,false) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Staff could not revoke access'; END IF;

  PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',owner_id)::text,true);
  IF public.get_my_gtr_shared_quotation(quote) IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.list_my_gtr_shared_quotations() q WHERE q.id=quote)
  THEN RAISE EXCEPTION 'Owner retained revoked PDF access'; END IF;
  RAISE NOTICE 'staff shared quotation only with its verified owner and revoked access';

  BEGIN
    PERFORM public.query_staff_bi('sales',now(),now()+interval '1 second',
      '{"dataset":"customer_quotation_outcomes","metrics":["quotations"]}'::jsonb);
    RAISE EXCEPTION 'Customer was allowed to read staff quotation analytics';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'staff session required' THEN RAISE; END IF;
  END;

  PERFORM set_config('request.jwt.claim.sub',fixture_admin::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',fixture_admin)::text,true);
  outcome:=public.query_staff_bi('sales',now(),now()+interval '1 second',
    '{"dataset":"customer_quotation_outcomes","metrics":["quotations","shared_quotations","posted_invoices","quoted_total"],"group_by":["account_access"]}'::jsonb);
  IF outcome#>>'{rows,0,group,account_access}' IS DISTINCT FROM 'Revoked'
      OR outcome#>>'{rows,0,group,currency}' IS DISTINCT FROM 'USD'
      OR (outcome#>>'{rows,0,values,quotations}')::numeric IS DISTINCT FROM 1
      OR (outcome#>>'{rows,0,values,shared_quotations}')::numeric IS DISTINCT FROM 1
      OR (outcome#>>'{rows,0,values,posted_invoices}')::numeric IS DISTINCT FROM 0
      OR (outcome#>>'{rows,0,values,quoted_total}')::numeric IS DISTINCT FROM (pdf_data->>'total')::numeric
      OR outcome::text LIKE '%' || owner_id::text || '%'
  THEN RAISE EXCEPTION 'Quotation outcomes lost verified shares, value or privacy'; END IF;
  RAISE NOTICE 'governed BI reports citation-ready quotation outcomes without customer identities';

  PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',owner_id)::text,true);
  owner_thread:=public.start_chat_thread('parts','Fixture quote request','Please prepare a quotation.');
  other_owner_thread:=public.start_chat_thread('parts','Other fixture request','Could you help with another item?');
  IF public.link_gtr_thread_quotation(owner_thread,quote)
     OR EXISTS (SELECT 1 FROM public.list_gtr_thread_quotation_candidates(owner_thread))
  THEN RAISE EXCEPTION 'Customer acquired staff-only quotation attribution'; END IF;

  PERFORM set_config('request.jwt.claim.sub',peer_id::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',peer_id)::text,true);
  peer_thread:=public.start_chat_thread('parts','Peer fixture request','Please prepare a quotation.');

  PERFORM set_config('request.jwt.claim.sub',fixture_admin::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',fixture_admin)::text,true);
  IF public.link_gtr_thread_quotation(peer_thread,quote)
    OR EXISTS (SELECT 1 FROM public.list_gtr_thread_quotation_candidates(peer_thread) c WHERE c.id=quote)
  THEN RAISE EXCEPTION 'Staff could link a different customer’s quotation'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.list_gtr_thread_quotation_candidates(owner_thread) c WHERE c.id=quote AND NOT c.linked)
  THEN RAISE EXCEPTION 'Staff could not discover the exact owner’s quotation'; END IF;
  IF NOT public.link_gtr_thread_quotation(owner_thread,quote)
      OR NOT public.link_gtr_thread_quotation(owner_thread,quote)
      OR public.link_gtr_thread_quotation(other_owner_thread,quote)
  THEN RAISE EXCEPTION 'Quotation attribution failed idempotency or allowed reassignment'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.list_gtr_thread_quotation_candidates(owner_thread) c WHERE c.id=quote AND c.linked)
  THEN RAISE EXCEPTION 'Staff could not read confirmed quotation attribution'; END IF;

  outcome:=public.query_staff_bi('sales',now(),now()+interval '1 second',
    '{"dataset":"customer_quotation_outcomes","metrics":["conversation_linked_quotations"],"group_by":["conversation_source"]}'::jsonb);
  IF outcome#>>'{rows,0,group,conversation_source}' IS DISTINCT FROM 'Staff-linked parts chat'
      OR (outcome#>>'{rows,0,values,conversation_linked_quotations}')::numeric IS DISTINCT FROM 1
      OR outcome::text LIKE '%' || owner_thread::text || '%'
  THEN RAISE EXCEPTION 'BI quotation attribution did not preserve its exact source and privacy'; END IF;
  RAISE NOTICE 'assigned conversations and same-owner quotation evidence are governed and deduplicated';

END $$;
ROLLBACK;
