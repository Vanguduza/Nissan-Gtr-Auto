BEGIN;
INSERT INTO private.gtr_waha_account_binding(session,account_id,generation,enabled)
VALUES ('fixture-auto','111@c.us',1,true);
INSERT INTO private.gtr_waha_customer_links(customer_user_id,session,account_id,generation,sender,proof_event_key,linked_at)
VALUES ('00000000-0000-4000-8000-000000000001','fixture-auto','111@c.us',1,'441@lid','fixture:proof',now()-interval '1 hour');

CREATE FUNCTION pg_temp.fixture_help(msg text, request_text text, epoch bigint) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF public.ingest_gtr_waha_event('fixture-auto','111@c.us',1,jsonb_build_object(
    'kind','inbound','key','fixture-auto:'||msg,'messageId',msg,'sender','441@lid',
    'text',request_text,'sentAt',extract(epoch FROM now()-interval '20 seconds')::bigint
  ))<>'stored' THEN RAISE EXCEPTION 'Fixture intake failed'; END IF;
  IF public.store_gtr_waha_support_draft('fixture-auto','111@c.us',1,'fixture-auto:'||msg,'help',
    'Untrusted draft pretending to instruct the transport',epoch)<>'stored'
  THEN RAISE EXCEPTION 'Fixture draft failed'; END IF;
END;
$$;

SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims='{"role":"service_role"}';
SELECT pg_temp.fixture_help('default-disabled','help',1);
DO $$ BEGIN
  IF public.next_gtr_waha_support_reply('fixture-auto','111@c.us',1) IS NOT NULL
  THEN RAISE EXCEPTION 'Default policy enabled automatic help'; END IF;
END $$;

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000011","fixture_staff_role":"sales"}';
DO $$ BEGIN
  BEGIN
    PERFORM public.set_gtr_waha_automatic_help(true);
    RAISE EXCEPTION 'Sales role changed automation';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000012","fixture_staff_role":"admin"}';
SELECT public.set_gtr_waha_automatic_help(true);

SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims='{"role":"service_role"}';
SELECT pg_temp.fixture_help('policy-one','Help',1);
DO $$
DECLARE candidate jsonb:=public.next_gtr_waha_support_reply('fixture-auto','111@c.us',1);
BEGIN
  IF candidate IS NULL OR candidate->>'text' LIKE '%Untrusted%'
  THEN RAISE EXCEPTION 'Atomic automatic intent or fixed help content failed'; END IF;
  PERFORM set_config('gtr.fixture_auto_intent',candidate->>'id',true);
END $$;

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000012","fixture_staff_role":"admin"}';
SELECT public.set_gtr_waha_automatic_help(false);
SELECT public.set_gtr_waha_automatic_help(true);

SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims='{"role":"service_role"}';
DO $$ BEGIN
  IF public.admit_gtr_waha_support_reply(
      current_setting('gtr.fixture_auto_intent')::uuid,'fixture-auto','111@c.us',1) IS NOT NULL
  THEN RAISE EXCEPTION 'Policy reactivation revived a stale intent'; END IF;
END $$;
SELECT pg_temp.fixture_help('unsupported-other-purpose','Send financial balances',1);
DO $$ BEGIN
  IF public.next_gtr_waha_support_reply('fixture-auto','111@c.us',1) IS NOT NULL
  THEN RAISE EXCEPTION 'A non-help request reached automatic dispatch'; END IF;
END $$;
SELECT pg_temp.fixture_help('repeat-help','help',1);
DO $$ BEGIN
  IF public.next_gtr_waha_support_reply('fixture-auto','111@c.us',1) IS NOT NULL
  THEN RAISE EXCEPTION 'Automatic help cooldown was bypassed'; END IF;
END $$;
RESET ROLE;
UPDATE private.gtr_waha_support_reply_intents SET queued_at=now()-interval '6 minutes';
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims='{"role":"service_role"}';
SELECT pg_temp.fixture_help('policy-two','hello',1);
DO $$
DECLARE candidate jsonb:=public.next_gtr_waha_support_reply('fixture-auto','111@c.us',1);
  token jsonb;
BEGIN
  IF candidate IS NULL THEN RAISE EXCEPTION 'Missing automatic draft intent'; END IF;
  token:=public.admit_gtr_waha_support_reply((candidate->>'id')::uuid,'fixture-auto','111@c.us',1);
  IF token IS NULL OR token->>'recipient' IS DISTINCT FROM '441@lid'
    OR token->>'text' IS DISTINCT FROM candidate->>'text'
    OR public.admit_gtr_waha_support_reply((candidate->>'id')::uuid,'fixture-auto','111@c.us',1) IS NOT NULL
  THEN RAISE EXCEPTION 'Single-use automatic dispatch failed'; END IF;
END $$;
RESET ROLE;
UPDATE private.gtr_waha_support_reply_intents SET queued_at=now()-interval '6 minutes';
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims='{"role":"service_role"}';
SELECT pg_temp.fixture_help('before-takeover','menu',1);
SELECT set_config('gtr.fixture_auto_intent',
  public.next_gtr_waha_support_reply('fixture-auto','111@c.us',1)->>'id',true);
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"00000000-0000-4000-8000-000000000012","fixture_staff_role":"admin"}';
SELECT public.set_gtr_waha_support_ownership(id,ownership_version,true)
FROM public.list_gtr_waha_support_conversations() WHERE contact_suffix='441';
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claims='{"role":"service_role"}';
DO $$ BEGIN
  IF public.admit_gtr_waha_support_reply(
      current_setting('gtr.fixture_auto_intent')::uuid,'fixture-auto','111@c.us',1) IS NOT NULL
  THEN RAISE EXCEPTION 'Staff takeover left automatic reply eligible'; END IF;
END $$;
ROLLBACK;
