-- Explicit standing consent can reserve the WhatsApp lane at outbox creation.
-- A healthy default, an existing general WhatsApp preference or account linking
-- alone confers no authority to select WAHA for a receipt.
CREATE TABLE private.gtr_waha_receipt_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  link_id uuid NOT NULL REFERENCES private.gtr_waha_customer_links(id),
  consented_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE UNIQUE INDEX gtr_waha_receipt_active_preference
  ON private.gtr_waha_receipt_preferences(link_id) WHERE revoked_at IS NULL;
ALTER TABLE private.gtr_waha_receipt_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_waha_receipt_preferences FROM PUBLIC,anon,authenticated,service_role;

ALTER TABLE private.gtr_waha_receipt_routes ADD COLUMN source_preference_id uuid
  REFERENCES private.gtr_waha_receipt_preferences(id);
CREATE INDEX gtr_waha_receipt_routes_source_preference
  ON private.gtr_waha_receipt_routes(source_preference_id) WHERE source_preference_id IS NOT NULL;

CREATE FUNCTION private.revoke_gtr_waha_receipt_preference(p_link_id uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  WITH revoked AS (
    UPDATE private.gtr_waha_receipt_preferences p SET revoked_at=clock_timestamp()
    WHERE p.link_id=p_link_id AND p.revoked_at IS NULL RETURNING p.id,p.revoked_at
  )
  UPDATE private.gtr_waha_receipt_routes r
  SET revoked_at=coalesce(r.revoked_at,revoked.revoked_at),
      state=CASE WHEN r.state IN ('queued','held') THEN 'revoked' ELSE r.state END
  FROM revoked WHERE r.source_preference_id=revoked.id AND r.state IN ('queued','held','claimed');
$$;
REVOKE ALL ON FUNCTION private.revoke_gtr_waha_receipt_preference(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.revoke_gtr_waha_receipt_preference_with_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM private.revoke_gtr_waha_receipt_preference(NEW.id);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.revoke_gtr_waha_receipt_preference_with_link() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER gtr_waha_receipt_preference_link_revoked
AFTER UPDATE OF revoked_at ON private.gtr_waha_customer_links
FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
EXECUTE FUNCTION private.revoke_gtr_waha_receipt_preference_with_link();

CREATE FUNCTION public.set_my_gtr_waha_receipt_preference(p_enabled boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=private.verified_gtr_waha_link_customer();
  linked private.gtr_waha_customer_links%ROWTYPE;
BEGIN
  IF actor IS NULL OR p_enabled IS NULL THEN RETURN false; END IF;
  SELECT l.* INTO linked FROM private.gtr_waha_customer_links l
  WHERE l.customer_user_id=actor AND l.revoked_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN NOT p_enabled; END IF;
  IF NOT p_enabled THEN
    PERFORM private.revoke_gtr_waha_receipt_preference(linked.id);
    RETURN true;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM auth.users u
    JOIN public.customers c ON c.profile_id=u.id AND c.whatsapp_receipts
    JOIN private.gtr_waha_account_binding b
      ON (b.session,b.account_id,b.generation)=(linked.session,linked.account_id,linked.generation) AND b.enabled
    WHERE u.id=actor AND u.phone_confirmed_at IS NOT NULL
      AND ltrim(u.phone,'+') ~ '^[1-9][0-9]{7,14}$'
      AND linked.sender=ltrim(u.phone,'+')||'@c.us'
      AND NOT EXISTS (SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=b.account_id)
  ) THEN RETURN false; END IF;
  INSERT INTO private.gtr_waha_receipt_preferences(link_id) VALUES (linked.id) ON CONFLICT DO NOTHING;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.set_my_gtr_waha_receipt_preference(boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.set_my_gtr_waha_receipt_preference(boolean) TO authenticated;

CREATE FUNCTION public.get_my_gtr_waha_receipt_preference() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.gtr_waha_customer_links l JOIN private.gtr_waha_receipt_preferences p
      ON p.link_id=l.id AND p.revoked_at IS NULL
    WHERE l.customer_user_id=private.verified_gtr_waha_link_customer() AND l.revoked_at IS NULL
  )
$$;
REVOKE ALL ON FUNCTION public.get_my_gtr_waha_receipt_preference() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_my_gtr_waha_receipt_preference() TO authenticated;

CREATE FUNCTION private.apply_gtr_waha_receipt_preference() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE selected record;
BEGIN
  IF NEW.channel<>'whatsapp' OR NEW.status<>'pending' OR NEW.attempt_count<>0
    OR NEW.whatsapp_transport IS NOT NULL OR NEW.recipient !~ '^\+[1-9][0-9]{7,14}$' THEN
    RETURN NEW;
  END IF;
  SELECT p.id,p.consented_at,l.session,l.account_id,l.generation,u.id AS actor INTO selected
  FROM public.sales_invoices i
  JOIN public.customers c ON c.id=i.customer_id AND c.whatsapp_receipts
  JOIN auth.users u ON u.id=c.profile_id
  JOIN private.gtr_waha_customer_links l ON l.customer_user_id=u.id AND l.revoked_at IS NULL
  JOIN private.gtr_waha_receipt_preferences p ON p.link_id=l.id AND p.revoked_at IS NULL
  WHERE i.id=NEW.document_id AND i.status='posted' AND u.phone_confirmed_at IS NOT NULL
    AND ltrim(u.phone,'+')=substring(NEW.recipient FROM 2)
    AND l.sender=substring(NEW.recipient FROM 2)||'@c.us'
  FOR SHARE OF l,p;
  IF NOT FOUND THEN RETURN NEW; END IF;

  INSERT INTO private.gtr_waha_receipt_routes(
    outbox_id,session,account_id,generation,consented_by,recipient,consent_at,source_preference_id
  ) VALUES (NEW.id,selected.session,selected.account_id,selected.generation,selected.actor,NEW.recipient,selected.consented_at,selected.id);
  -- Pin the original binding even if it now has a restriction. Never move an
  -- explicitly selected WAHA receipt onto the legacy provider.
  UPDATE public.customer_receipt_outbox SET whatsapp_transport='waha_gows' WHERE id=NEW.id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.apply_gtr_waha_receipt_preference() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER gtr_waha_receipt_apply_preference
AFTER INSERT ON public.customer_receipt_outbox
FOR EACH ROW EXECUTE FUNCTION private.apply_gtr_waha_receipt_preference();

NOTIFY pgrst,'reload schema';
