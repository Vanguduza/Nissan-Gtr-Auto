-- Expiry is a stock-release operation, not a payment cancellation authority.
-- Lock each order before checking provider evidence in a fresh statement.
CREATE OR REPLACE FUNCTION private.expire_commerce_checkouts_internal() RETURNS integer
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r record; v_count integer:=0; v_held integer:=0; v_safe boolean;
BEGIN
  FOR r IN SELECT o.id,o.state,o.active_payment_provider,o.active_payment_intent_id
    FROM public.commerce_orders o
    WHERE o.state IN ('awaiting_payment','payment_processing','payment_failed')
      AND o.reservation_expires_at<=now() AND o.settled_payment_entry_id IS NULL AND o.finalized_at IS NULL
    FOR UPDATE OF o SKIP LOCKED
  LOOP
    -- Unknown provider, missing intent, or a processing order with no pointer
    -- is an ambiguity, not proof of cancellation. All historical intent rows
    -- must be terminal-unpaid; any captured entry or unresolved split holds stock.
    SELECT (
      CASE
        WHEN r.active_payment_provider IS NULL AND r.active_payment_intent_id IS NULL
          THEN r.state IN ('awaiting_payment','payment_failed')
        WHEN r.active_payment_provider='paynow' THEN EXISTS (
          SELECT 1 FROM public.paynow_payment_intents i WHERE i.id=r.active_payment_intent_id AND i.commerce_order_id=r.id AND i.status IN ('failed','cancelled') AND i.payment_entry_id IS NULL)
        WHEN r.active_payment_provider='ecocash' THEN EXISTS (
          SELECT 1 FROM public.ecocash_payment_intents i WHERE i.id=r.active_payment_intent_id AND i.commerce_order_id=r.id AND i.status IN ('failed','cancelled') AND i.payment_entry_id IS NULL)
        WHEN r.active_payment_provider='contipay' THEN EXISTS (
          SELECT 1 FROM public.contipay_payment_intents i WHERE i.id=r.active_payment_intent_id AND i.commerce_order_id=r.id AND i.status IN ('failed','cancelled') AND i.payment_entry_id IS NULL)
        WHEN r.active_payment_provider='card_terminal' THEN EXISTS (
          SELECT 1 FROM public.pos_card_terminal_attempts i WHERE i.id=r.active_payment_intent_id AND i.commerce_order_id=r.id AND i.status IN ('declined','failed','cancelled') AND i.payment_entry_id IS NULL)
        ELSE false
      END
      AND NOT EXISTS (SELECT 1 FROM public.pos_split_payment_sessions s WHERE s.commerce_order_id=r.id AND s.status NOT IN ('settled','cancelled'))
      AND NOT EXISTS (SELECT 1 FROM public.paynow_payment_intents i LEFT JOIN public.paynow_provider_sessions p ON p.intent_id=i.id WHERE i.commerce_order_id=r.id AND (i.status NOT IN ('failed','cancelled') OR i.payment_entry_id IS NOT NULL OR (p.intent_id IS NOT NULL AND (p.state IS DISTINCT FROM 'terminal' OR COALESCE(lower(btrim(p.last_status)),'') NOT IN ('failed','cancelled')))))
      AND NOT EXISTS (SELECT 1 FROM public.ecocash_payment_intents i WHERE i.commerce_order_id=r.id AND (i.status NOT IN ('failed','cancelled') OR i.payment_entry_id IS NOT NULL))
      AND NOT EXISTS (SELECT 1 FROM public.contipay_payment_intents i WHERE i.commerce_order_id=r.id AND (i.status NOT IN ('failed','cancelled') OR i.payment_entry_id IS NOT NULL))
      AND NOT EXISTS (SELECT 1 FROM public.pos_card_terminal_attempts i WHERE i.commerce_order_id=r.id AND (i.status NOT IN ('declined','failed','cancelled') OR i.payment_entry_id IS NOT NULL))
    ) INTO v_safe;
    IF v_safe IS DISTINCT FROM true THEN
      v_held:=v_held+1;
      CONTINUE;
    END IF;
    PERFORM private.release_commerce_order(r.id,'payment_expired','reservation TTL expired; no unresolved or captured payment');
    v_count:=v_count+1;
  END LOOP;
  RAISE NOTICE 'commerce expiry: released %, held for payment reconciliation %',v_count,v_held;
  RETURN v_count;
END $$;
