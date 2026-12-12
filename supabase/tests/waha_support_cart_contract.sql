BEGIN;
INSERT INTO auth.users(id,phone,phone_confirmed_at) VALUES
 ('00000000-0000-4000-8000-000000000001','263700000000',now()),
 ('00000000-0000-4000-8000-000000000009','263700000009',now());
INSERT INTO public.customers VALUES
 ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001',true),
 ('00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000009',true);
INSERT INTO private.fixture_support_cart(id,actor)
VALUES('00000000-0000-4000-8000-000000000086','00000000-0000-4000-8000-000000000001');
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000001"}';
DO $$
DECLARE cart uuid:='00000000-0000-4000-8000-000000000086';
  saleable uuid:='00000000-0000-4000-8000-000000000051';
  quarantined uuid:='00000000-0000-4000-8000-000000000052';
  action uuid:='00000000-0000-4000-8000-000000000088';
  added uuid;
BEGIN
  IF public.add_gtr_support_cart_product(cart,quarantined,action) IS NOT NULL
  THEN RAISE EXCEPTION 'Quarantined stock entered cart'; END IF;
  added:=public.add_gtr_support_cart_product(cart,saleable,action);
  IF added IS NULL OR public.add_gtr_support_cart_product(cart,saleable,action) IS DISTINCT FROM added
    OR public.add_gtr_support_cart_product(cart,quarantined,action) IS NOT NULL
  THEN RAISE EXCEPTION 'Cart action idempotency failed'; END IF;
END $$;
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000009"}';
DO $$ BEGIN
  BEGIN
    PERFORM public.add_gtr_support_cart_product('00000000-0000-4000-8000-000000000086',
      '00000000-0000-4000-8000-000000000051','00000000-0000-4000-8000-000000000088');
    RAISE EXCEPTION 'Peer cart was accessible';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF (SELECT added FROM private.fixture_support_cart) IS DISTINCT FROM 1
  THEN RAISE EXCEPTION 'Cart request applied more than once'; END IF;
END $$;
ROLLBACK;
