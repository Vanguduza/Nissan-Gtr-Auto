-- Durable, server-only Paynow initiation and recovery state.
CREATE TABLE public.paynow_provider_sessions (
 intent_id uuid PRIMARY KEY REFERENCES public.paynow_payment_intents(id),
 state text NOT NULL CHECK (state IN ('initiating','ready','uncertain','terminal','review')),
 currency public.currency_code NOT NULL,
 amount numeric(18,2) NOT NULL CHECK (amount > 0),
 checkout_url text,
 poll_url text,
 provider_ref text,
 last_status text,
 next_check_at timestamptz NOT NULL DEFAULT now()+interval '15 minutes',
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK (state <> 'ready' OR (checkout_url IS NOT NULL AND poll_url IS NOT NULL))
);
ALTER TABLE public.paynow_provider_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.paynow_provider_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.paynow_provider_sessions TO service_role;
CREATE INDEX paynow_provider_sessions_due ON public.paynow_provider_sessions(next_check_at) WHERE state IN ('ready','uncertain');

-- Validate settlement amounts at the canonical intent write, including direct RPC callers.
CREATE FUNCTION private.validate_paynow_intent_settlement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE v_rate numeric; v_expected numeric; v_invoice public.sales_invoices%ROWTYPE; v_pending numeric;
BEGIN
 IF NEW.amount IS NULL OR NEW.amount<=0 OR NEW.amount<>round(NEW.amount,2) THEN
   RAISE EXCEPTION 'invalid Paynow amount';
 END IF;
 IF (NEW.settlement_currency IS NULL) <> (NEW.settlement_amount IS NULL) THEN
   RAISE EXCEPTION 'incomplete Paynow settlement';
 END IF;
 IF NEW.settlement_currency IS NOT NULL THEN
   IF NEW.settlement_currency=NEW.currency THEN
     IF NEW.settlement_amount<>NEW.amount THEN RAISE EXCEPTION 'Paynow same-currency amount mismatch'; END IF;
   ELSE
     v_rate:=public.get_zig_exchange_rate(CURRENT_DATE);
     IF v_rate IS NULL OR v_rate<=0 OR NEW.settlement_exchange_rate IS DISTINCT FROM v_rate THEN
       RAISE EXCEPTION 'current finance exchange rate required for Paynow';
     END IF;
     v_expected:=round(CASE WHEN NEW.currency='USD' THEN NEW.amount*v_rate ELSE NEW.amount/v_rate END,2);
     IF NEW.settlement_amount<>v_expected THEN RAISE EXCEPTION 'Paynow settlement amount mismatch'; END IF;
   END IF;
 END IF;
 IF NEW.commerce_order_id IS NULL AND NEW.metadata ? 'sales_invoice_id' THEN
   SELECT * INTO v_invoice FROM public.sales_invoices WHERE id=(NEW.metadata->>'sales_invoice_id')::uuid FOR UPDATE;
   IF NOT FOUND OR v_invoice.customer_id IS DISTINCT FROM NEW.customer_id OR v_invoice.currency<>NEW.currency OR v_invoice.status<>'posted' OR v_invoice.doc_type<>'invoice' THEN
     RAISE EXCEPTION 'invalid Paynow invoice allocation';
   END IF;
   SELECT COALESCE(sum(amount),0) INTO v_pending FROM public.paynow_payment_intents
   WHERE commerce_order_id IS NULL AND metadata->>'sales_invoice_id'=v_invoice.id::text AND status IN ('pending','authorized');
   IF NEW.amount+v_pending>v_invoice.total-v_invoice.amount_paid THEN
     RAISE EXCEPTION 'Paynow amount exceeds available invoice balance';
   END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.validate_paynow_intent_settlement() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER validate_paynow_intent_settlement BEFORE INSERT ON public.paynow_payment_intents FOR EACH ROW EXECUTE FUNCTION private.validate_paynow_intent_settlement();

-- Reuse in-flight invoice and split intents instead of creating duplicate provider sessions.
CREATE OR REPLACE FUNCTION public.create_customer_paynow_intent(p_sales_invoice_id uuid, p_method paynow_method, p_external_ref text DEFAULT NULL::text, p_amount numeric DEFAULT NULL::numeric, p_settlement_currency currency_code DEFAULT NULL::currency_code, p_settlement_amount numeric DEFAULT NULL::numeric, p_settlement_exchange_rate numeric DEFAULT NULL::numeric, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_cust uuid := public._current_customer_id();
  v_order public.commerce_orders%ROWTYPE;
  v_inv public.sales_invoices%ROWTYPE;
  v_open numeric;
  v_amount numeric;
  v_ref text;
  v_id uuid;
BEGIN
  IF v_cust IS NULL THEN RAISE EXCEPTION 'customer profile required'; END IF;

  SELECT * INTO v_order
  FROM public.commerce_orders
  WHERE id=p_sales_invoice_id AND customer_id=v_cust
  FOR UPDATE;

  IF FOUND THEN
    IF v_order.settled_payment_entry_id IS NOT NULL THEN RAISE EXCEPTION 'commerce order already paid'; END IF;
    IF v_order.reservation_expires_at IS NULL OR v_order.reservation_expires_at<=now() THEN
      PERFORM private.release_commerce_order(v_order.id,'payment_expired','payment attempted after reservation expiry');
      RAISE EXCEPTION 'checkout reservation expired; rebuild checkout';
    END IF;
    IF v_order.state NOT IN ('awaiting_payment','payment_processing','payment_failed') THEN
      RAISE EXCEPTION 'commerce order cannot accept payment in state %',v_order.state;
    END IF;

    v_amount:=COALESCE(p_amount,v_order.total);
    IF abs(v_amount-v_order.total)>0.001 THEN
      RAISE EXCEPTION 'commerce checkout requires full payment of %',v_order.total;
    END IF;

    v_id := private.active_commerce_payment_intent(v_order.id,'paynow');
    IF v_id IS NOT NULL THEN RETURN v_id; END IF;

    v_ref:=COALESCE(NULLIF(trim(p_external_ref),''),'PN-ORD-'||v_order.id::text||'-'||gen_random_uuid()::text);
    INSERT INTO public.paynow_payment_intents(
      external_ref,method,customer_id,amount,currency,exchange_rate_applied,
      settlement_currency,settlement_amount,settlement_exchange_rate,
      commerce_order_id,metadata,created_by
    ) VALUES(
      v_ref,p_method,v_order.customer_id,v_amount,v_order.currency,v_order.exchange_rate_applied,
      p_settlement_currency,p_settlement_amount,p_settlement_exchange_rate,
      v_order.id,COALESCE(p_metadata,'{}'::jsonb)||jsonb_build_object('commerce_order_id',v_order.id,'channel','storefront'),auth.uid()
    ) RETURNING id INTO v_id;

    UPDATE public.commerce_orders
    SET state='payment_processing',active_payment_provider='paynow',active_payment_intent_id=v_id,updated_at=now()
    WHERE id=v_order.id;

    PERFORM private.enqueue_commerce_event(
      'commerce:'||v_order.id::text||':paynow:'||v_id::text,
      'commerce.payment_intent_created',v_order.id,
      jsonb_build_object('provider','paynow','intent_id',v_id)
    );
    RETURN v_id;
  END IF;

  v_inv:=public._assert_customer_owns_invoice(p_sales_invoice_id);
  SELECT * INTO v_inv FROM public.sales_invoices WHERE id=v_inv.id FOR UPDATE;
  IF v_inv.doc_type<>'invoice' OR v_inv.status<>'posted' THEN RAISE EXCEPTION 'only posted invoices can receive payment intents'; END IF;
  v_open:=v_inv.total-v_inv.amount_paid;
  IF v_open<=0 THEN RAISE EXCEPTION 'invoice has no open balance'; END IF;
  v_amount:=COALESCE(p_amount,v_open);
  IF v_amount<=0 OR v_amount>v_open THEN RAISE EXCEPTION 'invalid payment amount'; END IF;
  SELECT id INTO v_id FROM public.paynow_payment_intents
   WHERE commerce_order_id IS NULL AND metadata->>'sales_invoice_id'=v_inv.id::text
    AND customer_id=v_inv.customer_id AND status IN ('pending','authorized')
    AND amount=v_amount AND method=p_method
    AND COALESCE(settlement_currency,currency)=COALESCE(p_settlement_currency,v_inv.currency)
    AND COALESCE(settlement_amount,amount)=COALESCE(p_settlement_amount,v_amount)
   ORDER BY created_at DESC LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  v_ref:=COALESCE(NULLIF(trim(p_external_ref),''),'PN-CUST-'||v_inv.id::text||'-'||gen_random_uuid()::text);

  INSERT INTO public.paynow_payment_intents(
    external_ref,method,customer_id,amount,currency,exchange_rate_applied,
    settlement_currency,settlement_amount,settlement_exchange_rate,metadata,created_by
  ) VALUES(
    v_ref,p_method,v_inv.customer_id,v_amount,v_inv.currency,v_inv.exchange_rate_applied,
    p_settlement_currency,p_settlement_amount,p_settlement_exchange_rate,
    COALESCE(p_metadata,'{}'::jsonb)||jsonb_build_object('sales_invoice_id',v_inv.id,'channel','storefront'),auth.uid()
  ) RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.create_pos_paynow_intent(p_order_id uuid, p_method paynow_method, p_external_ref text, p_metadata jsonb DEFAULT '{}'::jsonb)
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
 INSERT INTO public.paynow_payment_intents(external_ref,method,customer_id,amount,currency,exchange_rate_applied,commerce_order_id,metadata,created_by)
 VALUES(trim(p_external_ref),p_method,o.customer_id,o.total,o.currency,o.exchange_rate_applied,o.id,COALESCE(p_metadata,'{}'::jsonb)||jsonb_build_object('pos_commerce_order_id',o.id),auth.uid()) RETURNING id INTO v_id;
 UPDATE public.commerce_orders SET state='payment_processing',active_payment_provider='paynow',active_payment_intent_id=v_id,payment_exception=NULL,updated_at=now() WHERE id=o.id;
 RETURN v_id;
END $function$
;
CREATE OR REPLACE FUNCTION public.create_pos_split_paynow_intent(p_leg_id uuid, p_method paynow_method, p_external_ref text, p_metadata jsonb DEFAULT '{}'::jsonb)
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
 INSERT INTO public.paynow_payment_intents(external_ref,method,customer_id,amount,currency,exchange_rate_applied,commerce_order_id,metadata,created_by)
 VALUES(trim(p_external_ref),p_method,o.customer_id,l.requested_amount,s.currency,o.exchange_rate_applied,o.id,
  COALESCE(p_metadata,'{}'::jsonb)||jsonb_build_object('pos_commerce_order_id',o.id,'pos_split_leg_id',l.id),auth.uid()) RETURNING id INTO v_id;
 UPDATE public.pos_split_payment_legs SET status='pending',provider_intent_id=v_id,external_reference=trim(p_external_ref),updated_at=now() WHERE id=l.id;
 UPDATE public.commerce_orders SET state='payment_processing',active_payment_provider='paynow',active_payment_intent_id=v_id,payment_exception=NULL,updated_at=now() WHERE id=o.id;
 PERFORM private.refresh_pos_split_payment_session(s.id); RETURN v_id;
END $function$
;

-- Do not start a new leg while a planned Paynow leg is recoverable.
CREATE OR REPLACE FUNCTION public.add_pos_split_payment_leg(p_session_id uuid, p_tender payment_tender, p_amount numeric, p_request_id uuid, p_external_reference text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE s public.pos_split_payment_sessions%ROWTYPE; o public.commerce_orders%ROWTYPE; l public.pos_split_payment_legs%ROWTYPE;
 v_available NUMERIC; v_seq INTEGER; v_pe UUID; v_balance NUMERIC; v_held NUMERIC;
BEGIN
 PERFORM public._require_payments_staff();
 SELECT * INTO l FROM public.pos_split_payment_legs WHERE request_id=p_request_id;
 IF FOUND THEN RETURN jsonb_build_object('leg_id',l.id,'session',private.pos_split_payment_payload(l.session_id)); END IF;
 PERFORM private.refresh_pos_split_payment_session(p_session_id);
 SELECT * INTO s FROM public.pos_split_payment_sessions WHERE id=p_session_id FOR UPDATE;
 IF s.status IN('settled','refund_review','refund_pending','refunded','cancelled','finalizing') THEN RAISE EXCEPTION 'split session does not accept new payments in status %',s.status; END IF;
 IF EXISTS(SELECT 1 FROM public.pos_split_payment_legs WHERE session_id=s.id AND (status IN('pending','unknown') OR (status='planned' AND tender='paynow'))) THEN
  RAISE EXCEPTION 'reconcile the in-flight payment before starting another tender'; END IF;
 v_available:=round(s.total_amount-s.captured_amount-s.held_amount-s.pending_amount,2);
 IF COALESCE(p_amount,0)<=0 OR p_amount>v_available+(CASE WHEN p_tender='paynow' THEN 0 ELSE 0.01 END) THEN RAISE EXCEPTION 'split leg amount must be > 0 and <= available balance %',v_available; END IF;
 SELECT * INTO o FROM public.commerce_orders WHERE id=s.commerce_order_id FOR UPDATE;
 v_seq:=COALESCE((SELECT max(sequence_no) FROM public.pos_split_payment_legs WHERE session_id=s.id),0)+1;
 IF p_tender='bank' AND trim(COALESCE(p_external_reference,''))='' THEN RAISE EXCEPTION 'bank split payment requires a transfer/reference number'; END IF;
 INSERT INTO public.pos_split_payment_legs(session_id,request_id,sequence_no,tender,requested_amount,status,external_reference,created_by)
 VALUES(s.id,p_request_id,v_seq,p_tender,round(p_amount,2),CASE WHEN p_tender='store_credit' THEN 'held'::public.pos_split_payment_leg_status
  WHEN p_tender IN('cash','bank') THEN 'planned'::public.pos_split_payment_leg_status ELSE 'planned'::public.pos_split_payment_leg_status END,
  NULLIF(trim(COALESCE(p_external_reference,'')),''),auth.uid()) RETURNING * INTO l;
 IF p_tender='store_credit' THEN
  SELECT COALESCE(a.balance,0) INTO v_balance FROM public.store_credit_accounts a WHERE a.customer_id=o.customer_id AND a.currency=o.currency FOR UPDATE;
  SELECT COALESCE(SUM(x.requested_amount),0) INTO v_held FROM public.pos_split_payment_legs x JOIN public.pos_split_payment_sessions xs ON xs.id=x.session_id
   WHERE x.status='held' AND x.id<>l.id AND xs.currency=o.currency AND EXISTS(SELECT 1 FROM public.commerce_orders xo WHERE xo.id=xs.commerce_order_id AND xo.customer_id=o.customer_id);
  IF v_balance-v_held+0.001<l.requested_amount THEN RAISE EXCEPTION 'insufficient available store credit after active POS holds'; END IF;
  UPDATE public.pos_split_payment_legs SET locked_at=now() WHERE id=l.id;
 ELSIF p_tender IN('cash','bank') THEN
  v_pe:=public.create_payment_entry(o.customer_id,p_tender,l.requested_amount,o.currency,o.exchange_rate_applied,
    concat_ws(' · ','POS split '||p_tender::text||' '||s.id::text,l.external_reference));
  PERFORM private.post_pos_split_unapplied_payment_entry(v_pe,l.id);
  UPDATE public.pos_split_payment_legs SET status='captured',payment_entry_id=v_pe,locked_at=now(),provider_ref=l.external_reference,updated_at=now() WHERE id=l.id;
 END IF;
 PERFORM private.refresh_pos_split_payment_session(s.id);
 IF (SELECT status FROM public.pos_split_payment_sessions WHERE id=s.id)='fully_committed' THEN PERFORM private.finalize_pos_split_payment_session(s.id); END IF;
 RETURN jsonb_build_object('leg_id',l.id,'session',private.pos_split_payment_payload(s.id));
END $function$
;
