-- Customer assistant usage is bounded across concurrent Edge isolates.
CREATE TABLE private.storefront_assistant_usage (
  user_id uuid NOT NULL,
  used_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON private.storefront_assistant_usage (used_at);
CREATE INDEX ON private.storefront_assistant_usage (user_id, used_at);
ALTER TABLE private.storefront_assistant_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.storefront_assistant_usage FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON private.storefront_assistant_usage TO service_role;
CREATE FUNCTION public.reserve_storefront_assistant_usage(p_user_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF p_user_id IS NULL THEN RETURN false; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(1773628431);
  DELETE FROM private.storefront_assistant_usage WHERE used_at < now() - interval '24 hours';
  IF (SELECT count(*) FROM private.storefront_assistant_usage WHERE user_id = p_user_id) >= 10
     OR (SELECT count(*) FROM private.storefront_assistant_usage) >= 100 THEN RETURN false; END IF;
  INSERT INTO private.storefront_assistant_usage(user_id) VALUES (p_user_id);
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.reserve_storefront_assistant_usage(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_storefront_assistant_usage(uuid) TO service_role;
