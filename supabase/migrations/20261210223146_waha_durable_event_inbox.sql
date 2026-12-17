-- Independent inbound event inbox. No account binding is seeded or enabled.
CREATE TABLE private.gtr_waha_account_binding (
  session text NOT NULL CHECK(session ~ '^[a-zA-Z0-9_-]{1,64}$'),
  account_id text NOT NULL CHECK(account_id ~ '^[0-9]{1,20}@(c\.us|lid)$'),
  generation bigint NOT NULL CHECK(generation BETWEEN 1 AND 9007199254740991),
  enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(session,account_id,generation)
);
CREATE UNIQUE INDEX gtr_waha_one_enabled_session ON private.gtr_waha_account_binding(session) WHERE enabled;
ALTER TABLE private.gtr_waha_account_binding ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_waha_account_binding FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON private.gtr_waha_account_binding TO service_role;

CREATE TABLE private.gtr_waha_event_inbox (
  session text NOT NULL,
  account_id text NOT NULL,
  generation bigint NOT NULL,
  event_key text NOT NULL CHECK(length(event_key) BETWEEN 1 AND 600),
  event jsonb NOT NULL CHECK(jsonb_typeof(event)='object' AND octet_length(event::text)<=20000),
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(session,account_id,generation,event_key),
  FOREIGN KEY(session,account_id,generation) REFERENCES private.gtr_waha_account_binding(session,account_id,generation) ON DELETE RESTRICT
);
ALTER TABLE private.gtr_waha_event_inbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_waha_event_inbox FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON private.gtr_waha_event_inbox TO service_role;

-- Invoker rights only. No raw webhook envelope, auth material or URLs stored.
-- A queued event is not authorization for an outbound action. Future consumers
-- must revalidate the current account generation before any side effect.
CREATE OR REPLACE FUNCTION public.ingest_gtr_waha_event(p_session text,p_account_id text,p_generation bigint,p_event jsonb)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE k text; mid text; stage text; sender text; body text; kind text; previous jsonb;
BEGIN
  IF current_user <> 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
  IF p_event IS NULL OR jsonb_typeof(p_event)<>'object' OR octet_length(p_event::text)>20000 THEN RETURN 'invalid'; END IF;
  k:=p_event->>'key'; kind:=p_event->>'kind'; mid:=p_event->>'messageId';
  IF k IS NULL OR length(k)>600 THEN RETURN 'invalid'; END IF;
  IF kind='ack' THEN
    stage:=p_event->>'stage';
    IF mid IS NULL OR length(mid)>512 OR mid !~ '^[a-zA-Z0-9_@.:-]+$' OR stage IS NULL OR stage NOT IN ('provider_accepted','delivered','read') OR k IS DISTINCT FROM p_session||':'||mid||':'||stage OR p_event IS DISTINCT FROM jsonb_build_object('kind',kind,'key',k,'messageId',mid,'stage',stage) THEN RETURN 'invalid'; END IF;
  ELSIF kind='inbound' THEN
    sender:=p_event->>'sender'; body:=p_event->>'text';
    IF mid IS NULL OR length(mid)>512 OR mid !~ '^[a-zA-Z0-9_@.:-]+$' OR sender IS NULL OR sender !~ '^[0-9]+@(c\.us|lid)$' OR body IS NULL OR length(body)>4096 OR trim(body)='' OR k IS DISTINCT FROM p_session||':'||mid OR p_event IS DISTINCT FROM jsonb_build_object('kind',kind,'key',k,'messageId',mid,'sender',sender,'text',body) THEN RETURN 'invalid'; END IF;
  ELSIF kind='hold' THEN
    IF left(k,length(p_session)+1) IS DISTINCT FROM p_session||':' OR length(substring(k FROM length(p_session)+2))>512 OR substring(k FROM length(p_session)+2) !~ '^[a-zA-Z0-9_@.:-]+$' OR p_event IS DISTINCT FROM jsonb_build_object('kind',kind,'key',k) THEN RETURN 'invalid'; END IF;
  ELSE RETURN 'invalid'; END IF;
  IF NOT EXISTS(SELECT 1 FROM private.gtr_waha_account_binding b WHERE b.session=p_session AND b.account_id=p_account_id AND b.generation=p_generation AND b.enabled) THEN RETURN 'inactive'; END IF;
  INSERT INTO private.gtr_waha_event_inbox(session,account_id,generation,event_key,event)
    VALUES(p_session,p_account_id,p_generation,k,p_event) ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN 'stored'; END IF;
  SELECT i.event INTO previous FROM private.gtr_waha_event_inbox i WHERE i.session=p_session AND i.account_id=p_account_id AND i.generation=p_generation AND i.event_key=k;
  IF previous IS NOT DISTINCT FROM p_event THEN RETURN 'duplicate'; END IF;
  RETURN 'conflict';
END $$;
REVOKE ALL ON FUNCTION public.ingest_gtr_waha_event(text,text,bigint,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.ingest_gtr_waha_event(text,text,bigint,jsonb) TO service_role;

-- Account holds are append-only, keyed by account identity across generations.
-- A successful health event or a relink never clears this latch.
CREATE TABLE private.gtr_waha_account_holds (
  account_id text PRIMARY KEY,
  first_held_at timestamptz NOT NULL,
  source_session text NOT NULL,
  source_generation bigint NOT NULL,
  source_event_key text NOT NULL,
  FOREIGN KEY(source_session,account_id,source_generation,source_event_key)
    REFERENCES private.gtr_waha_event_inbox(session,account_id,generation,event_key)
);
ALTER TABLE private.gtr_waha_account_holds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_waha_account_holds FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON private.gtr_waha_account_holds TO service_role;

-- Provider acknowledgements are a monotonic projection, not receipt settlement.
CREATE TABLE private.gtr_waha_ack_state (
  session text NOT NULL,
  account_id text NOT NULL,
  generation bigint NOT NULL,
  provider_message_id text NOT NULL CHECK(length(provider_message_id) BETWEEN 1 AND 512),
  stage smallint NOT NULL CHECK(stage BETWEEN 1 AND 3),
  advanced_at timestamptz NOT NULL,
  PRIMARY KEY(session,account_id,generation,provider_message_id),
  FOREIGN KEY(session,account_id,generation) REFERENCES private.gtr_waha_account_binding(session,account_id,generation)
);
ALTER TABLE private.gtr_waha_ack_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.gtr_waha_ack_state FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON private.gtr_waha_ack_state TO service_role;
GRANT UPDATE(stage,advanced_at) ON private.gtr_waha_ack_state TO service_role;

CREATE FUNCTION private.project_gtr_waha_event() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v_stage smallint;
BEGIN
  IF NEW.event->>'kind'='hold' THEN
    INSERT INTO private.gtr_waha_account_holds(account_id,first_held_at,source_session,source_generation,source_event_key)
      VALUES(NEW.account_id,NEW.received_at,NEW.session,NEW.generation,NEW.event_key) ON CONFLICT DO NOTHING;
  ELSIF NEW.event->>'kind'='ack' THEN
    v_stage:=CASE NEW.event->>'stage' WHEN 'provider_accepted' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 END;
    INSERT INTO private.gtr_waha_ack_state(session,account_id,generation,provider_message_id,stage,advanced_at)
      VALUES(NEW.session,NEW.account_id,NEW.generation,NEW.event->>'messageId',v_stage,NEW.received_at)
      ON CONFLICT(session,account_id,generation,provider_message_id) DO UPDATE
      SET stage=EXCLUDED.stage,advanced_at=EXCLUDED.advanced_at
      WHERE private.gtr_waha_ack_state.stage<EXCLUDED.stage;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.project_gtr_waha_event() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.project_gtr_waha_event() TO service_role;
CREATE TRIGGER project_gtr_waha_event AFTER INSERT ON private.gtr_waha_event_inbox
FOR EACH ROW EXECUTE FUNCTION private.project_gtr_waha_event();
