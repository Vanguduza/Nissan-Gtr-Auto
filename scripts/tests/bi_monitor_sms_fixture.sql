-- Minimal isolated schema for the existing SMS outbox; actual enqueue routine from reconciled baseline.
DO $$ BEGIN IF current_database()<>'gtr_bi_fixture_20261211' THEN RAISE EXCEPTION 'isolated fixture required'; END IF; END $$;
ALTER TABLE auth.users ADD COLUMN phone text, ADD COLUMN phone_confirmed_at timestamptz;
CREATE TABLE public.sms_event_catalog(code text PRIMARY KEY,description text,category text,priority text,is_active boolean);
CREATE TABLE public.domain_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event_code text,dedupe_key text,payload jsonb,actor_user_id uuid,UNIQUE(event_code,dedupe_key));
CREATE TABLE public.sms_outbox(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),domain_event_id uuid,event_code text,recipient_user_id uuid,phone_e164 text,body text,status text DEFAULT 'pending',requires_reconciliation boolean DEFAULT false,UNIQUE(domain_event_id,recipient_user_id));
CREATE FUNCTION public._enqueue_customer_sms(p_event_code text, p_dedupe_key text, p_profile_id uuid, p_phone_e164 text, p_payload jsonb DEFAULT '{}'::jsonb, p_message_body text DEFAULT NULL::text, p_actor_user_id uuid DEFAULT auth.uid()) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_event_id UUID;
  v_body TEXT;
  v_desc TEXT;
  v_phone TEXT := NULLIF(trim(COALESCE(p_phone_e164, '')), '');
BEGIN
  IF p_profile_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.sms_event_catalog c
    WHERE c.code = p_event_code AND c.is_active
  ) THEN
    RAISE EXCEPTION 'Unknown or inactive event_code: %', p_event_code;
  END IF;

  INSERT INTO public.domain_events (event_code, dedupe_key, payload, actor_user_id)
  VALUES (
    p_event_code,
    p_dedupe_key,
    COALESCE(p_payload, '{}'::jsonb),
    p_actor_user_id
  )
  ON CONFLICT (event_code, dedupe_key) DO NOTHING
  RETURNING id INTO v_event_id;

  IF v_event_id IS NULL THEN
    SELECT id INTO v_event_id
    FROM public.domain_events
    WHERE event_code = p_event_code AND dedupe_key = p_dedupe_key;
  END IF;

  -- No phone → still record domain event; skip outbox (fail-closed, no send).
  IF v_phone IS NULL THEN
    RETURN v_event_id;
  END IF;

  SELECT description INTO v_desc FROM public.sms_event_catalog WHERE code = p_event_code;
  v_body := COALESCE(
    p_message_body,
    format('GTR Auto: %s (%s)', v_desc, p_event_code)
  );

  INSERT INTO public.sms_outbox (
    domain_event_id, event_code, recipient_user_id, phone_e164, body
  )
  VALUES (v_event_id, p_event_code, p_profile_id, v_phone, v_body)
  ON CONFLICT (domain_event_id, recipient_user_id) DO NOTHING;

  RETURN v_event_id;
END;
$$;
