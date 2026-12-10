-- Guest Paynow initiation uses only the possession-token-scoped reservation.
-- A durable claim is written before contacting the provider. An ambiguous
-- initiation is never automatically replayed; settlement remains the existing
-- verified Paynow webhook and commerce accounting pipeline.
CREATE FUNCTION public.claim_guest_paynow_checkout(p_request_id uuid,p_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE o public.commerce_orders%ROWTYPE; i public.paynow_payment_intents%ROWTYPE;
 v_id uuid; v_ref text;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'runtime role required' USING ERRCODE='42501'; END IF;
 IF p_request_id IS NULL OR coalesce(p_token,'') !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Guest order unavailable'; END IF;
 SELECT co.* INTO o FROM private.guest_checkout_requests g JOIN public.commerce_orders co ON co.id=g.order_id
 WHERE g.request_id=p_request_id AND g.token_hash=sha256(convert_to(p_token,'UTF8')) FOR UPDATE OF co;
 IF NOT FOUND THEN RAISE EXCEPTION 'Guest order unavailable'; END IF;
 IF o.settled_payment_entry_id IS NOT NULL THEN RETURN jsonb_build_object('state','settled'); END IF;
 IF o.reservation_expires_at IS NULL OR o.reservation_expires_at<=now()+interval '60 seconds'
 OR o.state NOT IN ('awaiting_payment','payment_processing','payment_failed') OR o.currency<>'USD' OR o.total<=0 THEN
  RAISE EXCEPTION 'Guest payment reservation unavailable';
 END IF;
 v_id:=private.active_commerce_payment_intent(o.id,'paynow');
 IF v_id IS NOT NULL THEN
  SELECT * INTO STRICT i FROM public.paynow_payment_intents WHERE id=v_id;
  IF i.metadata->>'guest_checkout' IS DISTINCT FROM 'true' THEN RETURN jsonb_build_object('state','pending_review'); END IF;
  IF i.metadata->>'guest_checkout_url' IS NOT NULL THEN RETURN jsonb_build_object('state','redirect','checkout_url',i.metadata->>'guest_checkout_url'); END IF;
  RETURN jsonb_build_object('state','pending_review');
 END IF;
 v_ref:='PN-GUEST-'||o.id::text||'-'||gen_random_uuid()::text;
 INSERT INTO public.paynow_payment_intents(external_ref,method,customer_id,amount,currency,exchange_rate_applied,commerce_order_id,metadata)
 VALUES(v_ref,'visa',o.customer_id,o.total,o.currency,o.exchange_rate_applied,o.id,jsonb_build_object('guest_checkout',true,'guest_initiation_state','claimed','channel','storefront'))
 RETURNING id INTO v_id;
 UPDATE public.commerce_orders SET state='payment_processing',active_payment_provider='paynow',active_payment_intent_id=v_id,updated_at=now() WHERE id=o.id;
 PERFORM private.enqueue_commerce_event('commerce:'||o.id::text||':paynow:'||v_id::text,'commerce.payment_intent_created',o.id,jsonb_build_object('provider','paynow','intent_id',v_id));
 RETURN jsonb_build_object('state','claimed','intent_id',v_id,'reference',v_ref,'amount',o.total);
END $$;
REVOKE ALL ON FUNCTION public.claim_guest_paynow_checkout(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_guest_paynow_checkout(uuid,text) TO service_role;

CREATE FUNCTION public.record_guest_paynow_checkout(p_intent_id uuid,p_checkout_url text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'runtime role required' USING ERRCODE='42501'; END IF;
 IF p_checkout_url IS NULL OR length(p_checkout_url)>2048 OR p_checkout_url !~ '^https://(www\.)?paynow\.co\.zw/' THEN RAISE EXCEPTION 'Invalid payment redirect'; END IF;
 UPDATE public.paynow_payment_intents i SET metadata=metadata||jsonb_build_object('guest_initiation_state','redirect_ready','guest_checkout_url',p_checkout_url),updated_at=now()
 WHERE i.id=p_intent_id AND i.status='pending' AND i.metadata->>'guest_checkout'='true' AND i.metadata->>'guest_initiation_state'='claimed'
 AND EXISTS(SELECT 1 FROM private.guest_checkout_requests g WHERE g.order_id=i.commerce_order_id);
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.record_guest_paynow_checkout(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_guest_paynow_checkout(uuid,text) TO service_role;
NOTIFY pgrst,'reload schema';
