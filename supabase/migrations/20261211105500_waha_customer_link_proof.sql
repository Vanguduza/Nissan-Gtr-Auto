-- A signed WhatsApp proof and an authenticated web confirmation are both required.
CREATE TABLE private.gtr_waha_link_challenges (
  customer_user_id uuid PRIMARY KEY,
  session text NOT NULL,
  account_id text NOT NULL,
  generation bigint NOT NULL,
  code_sha256 bytea NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  sender text CHECK (sender ~ '^[0-9]{1,20}@(c[.]us|lid)$'),
  proof_event_key text,
  proof_at timestamptz,
  confirmed_at timestamptz,
  UNIQUE (session,account_id,generation,proof_event_key),
  CONSTRAINT gtr_waha_link_challenge_binding FOREIGN KEY (session,account_id,generation)
    REFERENCES private.gtr_waha_account_binding(session,account_id,generation)
);

CREATE TABLE private.gtr_waha_customer_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_user_id uuid NOT NULL,
  session text NOT NULL,
  account_id text NOT NULL,
  generation bigint NOT NULL,
  sender text NOT NULL CHECK (sender ~ '^[0-9]{1,20}@(c[.]us|lid)$'),
  proof_event_key text NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CONSTRAINT gtr_waha_customer_link_binding FOREIGN KEY (session,account_id,generation)
    REFERENCES private.gtr_waha_account_binding(session,account_id,generation)
);
CREATE UNIQUE INDEX gtr_waha_one_active_link_per_user ON private.gtr_waha_customer_links(customer_user_id)
  WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX gtr_waha_one_active_link_per_sender ON private.gtr_waha_customer_links(account_id,sender)
  WHERE revoked_at IS NULL;
ALTER TABLE private.gtr_waha_customer_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gtr_waha_link_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_waha_customer_links,private.gtr_waha_link_challenges FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.verified_gtr_waha_link_customer() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT u.id FROM auth.users u
  WHERE auth.role()='authenticated' AND auth.uid()=u.id
    AND coalesce(auth.jwt()->>'is_anonymous','false')<>'true'
    AND (u.email_confirmed_at IS NOT NULL OR u.phone_confirmed_at IS NOT NULL)
    AND EXISTS (SELECT 1 FROM public.customers c WHERE c.profile_id=u.id)
$$;
REVOKE ALL ON FUNCTION private.verified_gtr_waha_link_customer() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.start_gtr_waha_customer_link()
RETURNS TABLE (code text, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid := private.verified_gtr_waha_link_customer();
  binding private.gtr_waha_account_binding%ROWTYPE;
  challenge_code text := replace(gen_random_uuid()::text,'-','');
  deadline timestamptz := now()+interval '15 minutes';
BEGIN
  IF actor IS NULL THEN RAISE EXCEPTION 'Verified customer required' USING ERRCODE='42501'; END IF;
  SELECT b.* INTO binding FROM private.gtr_waha_account_binding b
  WHERE b.enabled AND (SELECT count(*) FROM private.gtr_waha_account_binding x WHERE x.enabled)=1
    AND NOT EXISTS (SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=b.account_id);
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('gtr-waha-customer-link:'||actor::text,0));
  IF EXISTS (SELECT 1 FROM private.gtr_waha_customer_links l
    WHERE l.customer_user_id=actor AND l.revoked_at IS NULL)
  THEN RETURN; END IF;

  INSERT INTO private.gtr_waha_link_challenges AS c(
    customer_user_id,session,account_id,generation,code_sha256,expires_at
  ) VALUES (
    actor,binding.session,binding.account_id,binding.generation,
    sha256(convert_to(challenge_code,'UTF8')),deadline
  ) ON CONFLICT (customer_user_id) DO UPDATE
    SET session=excluded.session, account_id=excluded.account_id, generation=excluded.generation,
      code_sha256=excluded.code_sha256, expires_at=excluded.expires_at,
      sender=NULL,proof_event_key=NULL,proof_at=NULL,confirmed_at=NULL;
  RETURN QUERY SELECT 'GTR LINK '||challenge_code,deadline;
END;
$$;

CREATE FUNCTION public.record_gtr_waha_customer_link_proof(
  p_session text,p_account_id text,p_generation bigint,p_sender text,p_event_key text,p_code_hash text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE challenge private.gtr_waha_link_challenges%ROWTYPE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
  THEN RAISE EXCEPTION 'Service role required' USING ERRCODE='42501'; END IF;
  IF p_sender IS NULL OR p_sender !~ '^[0-9]{1,20}@(c[.]us|lid)$'
    OR p_event_key IS NULL OR length(p_event_key)>640
    OR left(p_event_key,length(p_session)+1) IS DISTINCT FROM p_session||':'
    OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$'
  THEN RETURN false; END IF;

  SELECT c.* INTO challenge FROM private.gtr_waha_link_challenges c
  JOIN private.gtr_waha_account_binding b USING (session,account_id,generation)
  WHERE (c.session,c.account_id,c.generation)=(p_session,p_account_id,p_generation)
    AND c.code_sha256=decode(p_code_hash,'hex') AND c.expires_at>now() AND b.enabled
    AND NOT EXISTS (SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=b.account_id)
  FOR UPDATE OF c;
  IF NOT FOUND THEN RETURN false; END IF;
  IF challenge.proof_at IS NOT NULL
  THEN RETURN challenge.sender=p_sender AND challenge.proof_event_key=p_event_key; END IF;

  UPDATE private.gtr_waha_link_challenges SET sender=p_sender,proof_at=now(),proof_event_key=p_event_key
  WHERE customer_user_id=challenge.customer_user_id;
  RETURN true;
EXCEPTION WHEN unique_violation THEN
  RETURN false;
END;
$$;

CREATE FUNCTION public.confirm_gtr_waha_customer_link(p_challenge_expires_at timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor uuid := private.verified_gtr_waha_link_customer();
  challenge private.gtr_waha_link_challenges%ROWTYPE;
BEGIN
  IF actor IS NULL THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('gtr-waha-customer-link:'||actor::text,0));
  SELECT c.* INTO challenge FROM private.gtr_waha_link_challenges c
  JOIN private.gtr_waha_account_binding b USING (session,account_id,generation)
  WHERE c.customer_user_id=actor AND c.expires_at=p_challenge_expires_at AND c.expires_at>now()
    AND c.proof_at IS NOT NULL AND b.enabled
    AND NOT EXISTS (SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=b.account_id)
  FOR UPDATE OF c;
  IF NOT FOUND THEN RETURN false; END IF;

  INSERT INTO private.gtr_waha_customer_links(customer_user_id,session,account_id,generation,sender,proof_event_key)
  VALUES(actor,challenge.session,challenge.account_id,challenge.generation,challenge.sender,challenge.proof_event_key)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND AND NOT EXISTS (
    SELECT 1 FROM private.gtr_waha_customer_links l WHERE l.customer_user_id=actor
      AND l.revoked_at IS NULL
      AND (l.session,l.account_id,l.generation,l.sender)=(challenge.session,challenge.account_id,challenge.generation,challenge.sender)
  ) THEN RETURN false; END IF;
  UPDATE private.gtr_waha_link_challenges SET confirmed_at=coalesce(confirmed_at,now())
  WHERE customer_user_id=actor;
  RETURN true;
END;
$$;

CREATE FUNCTION public.get_my_gtr_waha_customer_link()
RETURNS TABLE (state text, contact_suffix text, expires_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=private.verified_gtr_waha_link_customer();
BEGIN
  IF actor IS NULL THEN RETURN; END IF;
  RETURN QUERY
    SELECT CASE WHEN b.enabled THEN 'linked' ELSE 'relink_required' END,
      right(split_part(l.sender,'@',1),4),NULL::timestamptz
    FROM private.gtr_waha_customer_links l
    JOIN private.gtr_waha_account_binding b USING (session,account_id,generation)
    WHERE l.customer_user_id=actor AND l.revoked_at IS NULL;
  IF FOUND THEN RETURN; END IF;
  RETURN QUERY
    SELECT CASE WHEN c.proof_at IS NULL THEN 'awaiting_whatsapp' ELSE 'awaiting_confirmation' END,
      right(split_part(c.sender,'@',1),4),c.expires_at
    FROM private.gtr_waha_link_challenges c
    JOIN private.gtr_waha_account_binding b USING (session,account_id,generation)
    WHERE c.customer_user_id=actor AND c.expires_at>now() AND b.enabled;
END;
$$;

CREATE FUNCTION public.revoke_my_gtr_waha_customer_link() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); changed boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR actor IS NULL
    OR coalesce(auth.jwt()->>'is_anonymous','false')='true' THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('gtr-waha-customer-link:'||actor::text,0));
  DELETE FROM private.gtr_waha_link_challenges WHERE customer_user_id=actor;
  changed := FOUND;
  UPDATE private.gtr_waha_customer_links SET revoked_at=now()
  WHERE customer_user_id=actor AND revoked_at IS NULL;
  RETURN changed OR FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.start_gtr_waha_customer_link(),
  public.confirm_gtr_waha_customer_link(timestamptz),public.get_my_gtr_waha_customer_link(),
  public.revoke_my_gtr_waha_customer_link(),public.record_gtr_waha_customer_link_proof(text,text,bigint,text,text,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.start_gtr_waha_customer_link(),
  public.confirm_gtr_waha_customer_link(timestamptz),public.get_my_gtr_waha_customer_link(),
  public.revoke_my_gtr_waha_customer_link() TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_gtr_waha_customer_link_proof(text,text,bigint,text,text,text) TO service_role;
NOTIFY pgrst,'reload schema';
