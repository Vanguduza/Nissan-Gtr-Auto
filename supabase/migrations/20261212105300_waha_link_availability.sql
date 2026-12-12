CREATE FUNCTION public.can_start_gtr_waha_customer_link() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT private.verified_gtr_waha_link_customer() IS NOT NULL
    AND (SELECT count(*) FROM private.gtr_waha_account_binding WHERE enabled)=1
    AND EXISTS (
      SELECT 1 FROM private.gtr_waha_account_binding b WHERE b.enabled
      AND NOT EXISTS (SELECT 1 FROM private.gtr_waha_account_holds h WHERE h.account_id=b.account_id)
    )
    AND NOT EXISTS (
      SELECT 1 FROM private.gtr_waha_customer_links l
      WHERE l.customer_user_id=auth.uid() AND l.revoked_at IS NULL
    )
$$;
REVOKE ALL ON FUNCTION public.can_start_gtr_waha_customer_link() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.can_start_gtr_waha_customer_link() TO authenticated;
NOTIFY pgrst,'reload schema';
