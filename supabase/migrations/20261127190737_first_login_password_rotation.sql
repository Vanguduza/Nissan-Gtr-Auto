BEGIN;

CREATE OR REPLACE FUNCTION public.protect_profile_staff_flag()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'extensions'
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon', 'authenticator') THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.is_staff OR NEW.must_change_password THEN
        RAISE EXCEPTION 'staff access and password rotation are managed by the server';
      END IF;
    ELSIF NEW.is_staff IS DISTINCT FROM OLD.is_staff
       OR NEW.must_change_password IS DISTINCT FROM OLD.must_change_password THEN
      RAISE EXCEPTION 'staff access and password rotation are managed by the server';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE FUNCTION private.complete_staff_password_rotation()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  UPDATE public.profiles
  SET must_change_password = false
  WHERE id = NEW.id AND must_change_password;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.complete_staff_password_rotation()
FROM PUBLIC, anon, authenticated, authenticator, service_role;

CREATE TRIGGER gtr_complete_staff_password_rotation
AFTER UPDATE OF encrypted_password ON auth.users
FOR EACH ROW
WHEN (
  NEW.encrypted_password <> ''
  AND OLD.encrypted_password IS DISTINCT FROM NEW.encrypted_password
)
EXECUTE FUNCTION private.complete_staff_password_rotation();

-- Existing clients call this after Supabase Auth updates the password.
-- Keep the API compatible while making rotation a server-side event.
CREATE OR REPLACE FUNCTION public.clear_must_change_password()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not authenticated';
  END IF;
  IF EXISTS (
    SELECT FROM public.profiles WHERE id = auth.uid() AND must_change_password
  ) THEN
    RAISE EXCEPTION 'change your password through Supabase Auth first';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.has_staff_role(roles public.staff_role[])
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.staff_roles sr
    JOIN public.profiles p ON p.id = sr.user_id
    WHERE sr.user_id = auth.uid()
      AND sr.role = ANY (roles)
      AND NOT p.must_change_password
  );
$$;

CREATE OR REPLACE FUNCTION public.is_staff()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT COALESCE(
    (SELECT is_staff AND NOT must_change_password FROM public.profiles WHERE id = auth.uid()),
    false
  );
$$;

COMMIT;
