-- Support optional alternate settlement currency/amount/exchange_rate (e.g. ZIG)
-- on POS full-order and POS split-leg Paynow payment intents.
DROP FUNCTION IF EXISTS public.create_pos_paynow_intent(uuid, public.paynow_method, text, jsonb);
CREATE OR REPLACE FUNCTION public.create_pos_paynow_intent(
  p_order_id uuid,
  p_method public.paynow_method,
  p_external_ref text,
  p_metadata jsonb DEFAULT '{}'::jsonb,
  p_settlement_currency public.currency_code DEFAULT NULL::public.currency_code,
  p_settlement_amount numeric DEFAULT NULL::numeric,
  p_settlement_exchange_rate numeric DEFAULT NULL::numeric
)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE o public.commerce_orders%ROWTYPE; v_id UUID;
BEGIN
 PERFORM public._require_payments_staff(); SELECT * INTO o FROM public.commerce_orders WHERE id=p_order_id FOR UPDATE;
 IF NOT FOUND OR o.settled_payment_entry_id IS NOT NULL THEN RAISE EXCEPTION 'unsettled commerce order required'; END IF;
 IF o.reservation_expires_at IS NULL OR o.reservation_expires_at<=now() THEN RAISE EXCEPTION 'commerce reservation expired'; END IF;
 IF EXISTS(SELECT 1 FROM public.pos_split_payment_sessions WHERE commerce_order_id=o.id AND status NOT IN ('settled','cancelled','refunded')) THEN RAISE EXCEPTION 'active split session must be paid by its individual legs'; END IF;
 IF o.state='payment_processing' AND o.active_payment_provider IS DISTINCT FROM 'paynow' THEN RAISE EXCEPTION 'another payment provider is already processing'; END IF;
 SELECT id INTO v_id FROM public.paynow_payment_intents WHERE commerce_order_id=p_order_id AND status IN('pending','authorized') ORDER BY created_at DESC LIMIT 1;
 IF v_id IS NOT NULL THEN RETURN v_id; END IF;
 INSERT INTO public.paynow_payment_intents(
  external_ref,method,customer_id,amount,currency,exchange_rate_applied,
  settlement_currency,settlement_amount,settlement_exchange_rate,
  commerce_order_id,metadata,created_by
 ) VALUES(
  trim(p_external_ref),p_method,o.customer_id,o.total,o.currency,o.exchange_rate_applied,
  p_settlement_currency,p_settlement_amount,p_settlement_exchange_rate,
  o.id,COALESCE(p_metadata,'{}'::jsonb)||jsonb_build_object('pos_commerce_order_id',o.id),auth.uid()
 ) RETURNING id INTO v_id;
 UPDATE public.commerce_orders SET state='payment_processing',active_payment_provider='paynow',active_payment_intent_id=v_id,payment_exception=NULL,updated_at=now() WHERE id=o.id;
 RETURN v_id;
END $function$;

REVOKE ALL ON FUNCTION public.create_pos_paynow_intent(uuid, public.paynow_method, text, jsonb, public.currency_code, numeric, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_pos_paynow_intent(uuid, public.paynow_method, text, jsonb, public.currency_code, numeric, numeric) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.create_pos_split_paynow_intent(uuid, public.paynow_method, text, jsonb);
CREATE OR REPLACE FUNCTION public.create_pos_split_paynow_intent(
  p_leg_id uuid,
  p_method public.paynow_method,
  p_external_ref text,
  p_metadata jsonb DEFAULT '{}'::jsonb,
  p_settlement_currency public.currency_code DEFAULT NULL::public.currency_code,
  p_settlement_amount numeric DEFAULT NULL::numeric,
  p_settlement_exchange_rate numeric DEFAULT NULL::numeric
)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE l public.pos_split_payment_legs%ROWTYPE; s public.pos_split_payment_sessions%ROWTYPE; o public.commerce_orders%ROWTYPE; v_id UUID;
BEGIN
 PERFORM public._require_payments_staff(); SELECT * INTO l FROM public.pos_split_payment_legs WHERE id=p_leg_id FOR UPDATE;
 IF NOT FOUND OR l.tender<>'paynow' THEN RAISE EXCEPTION 'Paynow split leg required'; END IF;
 IF l.status IN ('pending','unknown') AND l.provider_intent_id IS NOT NULL THEN RETURN l.provider_intent_id; END IF;
 IF l.status<>'planned' THEN RAISE EXCEPTION 'planned Paynow split leg required'; END IF;
 SELECT * INTO s FROM public.pos_split_payment_sessions WHERE id=l.session_id FOR UPDATE; SELECT * INTO o FROM public.commerce_orders WHERE id=s.commerce_order_id FOR UPDATE;
 IF s.status NOT IN ('open','partially_captured','leg_pending') OR o.reservation_expires_at IS NULL OR o.reservation_expires_at<=now() THEN RAISE EXCEPTION 'split payment session is not payable'; END IF;
 IF l.requested_amount<=0 OR l.requested_amount>round(s.total_amount-s.captured_amount-s.held_amount-s.pending_amount,2) THEN RAISE EXCEPTION 'Paynow part exceeds available balance'; END IF;
 INSERT INTO public.paynow_payment_intents(
  external_ref,method,customer_id,amount,currency,exchange_rate_applied,
  settlement_currency,settlement_amount,settlement_exchange_rate,
  commerce_order_id,metadata,created_by
 ) VALUES(
  trim(p_external_ref),p_method,o.customer_id,l.requested_amount,s.currency,o.exchange_rate_applied,
  p_settlement_currency,p_settlement_amount,p_settlement_exchange_rate,
  o.id,COALESCE(p_metadata,'{}'::jsonb)||jsonb_build_object('pos_commerce_order_id',o.id,'pos_split_leg_id',l.id),auth.uid()
 ) RETURNING id INTO v_id;
 UPDATE public.pos_split_payment_legs SET status='pending',provider_intent_id=v_id,external_reference=trim(p_external_ref),updated_at=now() WHERE id=l.id;
 UPDATE public.commerce_orders SET state='payment_processing',active_payment_provider='paynow',active_payment_intent_id=v_id,payment_exception=NULL,updated_at=now() WHERE id=o.id;
 PERFORM private.refresh_pos_split_payment_session(s.id); RETURN v_id;
END $function$;

REVOKE ALL ON FUNCTION public.create_pos_split_paynow_intent(uuid, public.paynow_method, text, jsonb, public.currency_code, numeric, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_pos_split_paynow_intent(uuid, public.paynow_method, text, jsonb, public.currency_code, numeric, numeric) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
