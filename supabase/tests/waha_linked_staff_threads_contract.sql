BEGIN;
INSERT INTO private.gtr_waha_account_binding(session,account_id,generation,enabled)
VALUES ('fixture','111@c.us',1,true);
INSERT INTO private.gtr_waha_support_conversations(id,account_id,sender,last_message_at,assigned_to)
VALUES ('00000000-0000-4000-8000-000000000071','111@c.us','441@lid',now(),
        '00000000-0000-4000-8000-000000000011');
INSERT INTO private.gtr_waha_customer_links(customer_user_id,session,account_id,generation,sender,proof_event_key)
VALUES ('00000000-0000-4000-8000-000000000001','fixture','111@c.us',1,'441@lid','fixture:proof');
INSERT INTO public.chat_threads(id,customer_user_id,status,subject)
VALUES
 ('00000000-0000-4000-8000-000000000081','00000000-0000-4000-8000-000000000001','open','Permitted related thread'),
 ('00000000-0000-4000-8000-000000000082','00000000-0000-4000-8000-000000000001','closed','Another staff member closed this'),
 ('00000000-0000-4000-8000-000000000083','00000000-0000-4000-8000-000000000002','open','Another customer');

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000011","fixture_staff_role":"sales"}';
DO $$ BEGIN
  IF (SELECT array_agg(thread_id) FROM public.list_gtr_waha_linked_staff_threads(
    '00000000-0000-4000-8000-000000000071')) IS DISTINCT FROM ARRAY['00000000-0000-4000-8000-000000000081'::uuid]
  THEN RAISE EXCEPTION 'Related thread scope failed'; END IF;
END $$;
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000012","fixture_staff_role":"sales"}';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.list_gtr_waha_linked_staff_threads('00000000-0000-4000-8000-000000000071'))
  THEN RAISE EXCEPTION 'Unassigned staff saw linked customer threads'; END IF;
END $$;
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000001"}';
DO $$ BEGIN
  BEGIN
    PERFORM public.list_gtr_waha_linked_staff_threads('00000000-0000-4000-8000-000000000071');
    RAISE EXCEPTION 'Customer accessed the staff projection';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
UPDATE private.gtr_waha_customer_links SET revoked_at=now() WHERE sender='441@lid';
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000011","fixture_staff_role":"sales"}';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.list_gtr_waha_linked_staff_threads('00000000-0000-4000-8000-000000000071'))
  THEN RAISE EXCEPTION 'Revoked contact still exposes related threads'; END IF;
END $$;
ROLLBACK;
