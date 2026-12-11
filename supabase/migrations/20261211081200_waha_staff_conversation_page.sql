-- Search the staff inbox by visible contact suffix and current assignment.
CREATE INDEX gtr_waha_support_conversation_suffix
  ON private.gtr_waha_support_conversations ((right(split_part(sender, '@', 1), 4)));

CREATE FUNCTION public.list_gtr_waha_support_conversation_page(
  p_limit integer DEFAULT 25,
  p_contact_suffix text DEFAULT NULL,
  p_assignment text DEFAULT 'all',
  p_before_at timestamptz DEFAULT NULL,
  p_before_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid, contact_suffix text, last_message_at timestamptz, assigned_to uuid, ownership_version bigint
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor uuid := private.require_gtr_waha_chat_staff();
BEGIN
  IF (p_contact_suffix IS NOT NULL AND p_contact_suffix !~ '^[0-9]{1,4}$')
    OR p_assignment IS NULL OR p_assignment NOT IN ('all', 'mine', 'unassigned')
    OR (p_before_at IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'Invalid inbox filter or cursor' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT c.id, right(split_part(c.sender, '@', 1), 4), c.last_message_at, c.assigned_to, c.ownership_version
  FROM private.gtr_waha_support_conversations c
  WHERE (p_contact_suffix IS NULL OR right(split_part(c.sender, '@', 1), 4) = p_contact_suffix)
    AND (p_assignment = 'all' OR (p_assignment = 'mine' AND c.assigned_to = actor)
      OR (p_assignment = 'unassigned' AND c.assigned_to IS NULL))
    AND (p_before_at IS NULL OR (c.last_message_at, c.id) < (p_before_at, p_before_id))
  ORDER BY c.last_message_at DESC, c.id DESC
  LIMIT least(greatest(coalesce(p_limit, 25), 1), 100);
END;
$$;
REVOKE ALL ON FUNCTION public.list_gtr_waha_support_conversation_page(integer, text, text, timestamptz, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_gtr_waha_support_conversation_page(integer, text, text, timestamptz, uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
