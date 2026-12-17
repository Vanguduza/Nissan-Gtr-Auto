-- Run against a disposable database with the inbox migration installed.
-- Synthetic account identities only; transaction rolls back all test rows.
BEGIN;
INSERT INTO private.gtr_waha_account_binding(session,account_id,generation,enabled) VALUES
 ('fixture','111@c.us',1,true),('fixture','111@c.us',2,false),('fixture','222@c.us',3,false);
DO $$ BEGIN
 IF has_function_privilege('anon','public.ingest_gtr_waha_event(text,text,bigint,jsonb)','EXECUTE') OR has_function_privilege('authenticated','public.ingest_gtr_waha_event(text,text,bigint,jsonb)','EXECUTE') THEN RAISE EXCEPTION 'Untrusted role can invoke inbox'; END IF;
 IF has_table_privilege('anon','private.gtr_waha_event_inbox','SELECT') OR has_table_privilege('authenticated','private.gtr_waha_event_inbox','SELECT') OR has_table_privilege('service_role','private.gtr_waha_account_binding','UPDATE') THEN RAISE EXCEPTION 'Unexpected table grants'; END IF;
END $$;
SET LOCAL ROLE service_role;
DO $$
DECLARE event jsonb := '{"kind":"inbound","key":"fixture:synthetic","messageId":"synthetic","sender":"123@lid","text":"Synthetic customer request"}';
BEGIN
 IF public.ingest_gtr_waha_event('fixture','111@c.us',1,event) IS DISTINCT FROM 'stored' THEN RAISE EXCEPTION 'first insert'; END IF;
 IF public.ingest_gtr_waha_event('fixture','111@c.us',1,event) IS DISTINCT FROM 'duplicate' THEN RAISE EXCEPTION 'identical replay'; END IF;
 IF public.ingest_gtr_waha_event('fixture','111@c.us',1,event||'{"sentAt":1800000000}') IS DISTINCT FROM 'duplicate' THEN RAISE EXCEPTION 'historical replay with creation date'; END IF;
 IF public.ingest_gtr_waha_event('fixture','111@c.us',1,event||'{"sentAt":"1800000000"}') IS DISTINCT FROM 'invalid' THEN RAISE EXCEPTION 'non-numeric creation date accepted'; END IF;
 IF EXISTS (SELECT 1 FROM private.gtr_waha_event_inbox WHERE event_key='fixture:synthetic' AND gtr_waha_event_inbox.event ? 'sentAt') THEN RAISE EXCEPTION 'replay changed historical creation evidence'; END IF;
 IF public.ingest_gtr_waha_event('fixture','111@c.us',1,event||'{"text":"changed"}') IS DISTINCT FROM 'conflict' THEN RAISE EXCEPTION 'conflicting replay'; END IF;
 IF public.ingest_gtr_waha_event('fixture','111@c.us',2,event) IS DISTINCT FROM 'inactive' THEN RAISE EXCEPTION 'inactive generation'; END IF;
 IF public.ingest_gtr_waha_event('fixture','222@c.us',3,event) IS DISTINCT FROM 'inactive' THEN RAISE EXCEPTION 'inactive account'; END IF;
 IF public.ingest_gtr_waha_event('fixture','111@c.us',1,event||'{"key":"other:synthetic"}') IS DISTINCT FROM 'invalid' THEN RAISE EXCEPTION 'invalid key'; END IF;
 IF public.ingest_gtr_waha_event('fixture','111@c.us',1,event||'{"raw":"extra"}') IS DISTINCT FROM 'invalid' THEN RAISE EXCEPTION 'raw field accepted'; END IF;
 IF public.ingest_gtr_waha_event('fixture','111@c.us',1,'{"kind":"ack","key":"fixture:synthetic:read","messageId":"synthetic","stage":"read"}') IS DISTINCT FROM 'stored' THEN RAISE EXCEPTION 'ack insert'; END IF;
 IF public.ingest_gtr_waha_event('fixture','111@c.us',1,'{"kind":"hold","key":"fixture:evt_test"}') IS DISTINCT FROM 'stored' THEN RAISE EXCEPTION 'hold insert'; END IF;
 IF public.ingest_gtr_waha_event('fixture','111@c.us',1,'{"kind":"ack","key":"fixture:synthetic:delivered","messageId":"synthetic","stage":"delivered"}') IS DISTINCT FROM 'stored' THEN RAISE EXCEPTION 'late delivered event'; END IF;
 IF (SELECT stage FROM private.gtr_waha_ack_state WHERE session='fixture' AND account_id='111@c.us' AND generation=1 AND provider_message_id='synthetic') IS DISTINCT FROM 3 THEN RAISE EXCEPTION 'ack regressed'; END IF;
 IF (SELECT source_generation FROM private.gtr_waha_account_holds WHERE account_id='111@c.us') IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'hold missing'; END IF;
 IF (SELECT count(*) FROM private.gtr_waha_event_inbox WHERE session='fixture')<>4 THEN RAISE EXCEPTION 'unexpected row count'; END IF;
END $$;
RESET ROLE;
UPDATE private.gtr_waha_account_binding SET enabled=false WHERE session='fixture' AND generation=1;
UPDATE private.gtr_waha_account_binding SET enabled=true WHERE session='fixture' AND generation=2;
SET LOCAL ROLE service_role;
DO $$
DECLARE event jsonb := '{"kind":"inbound","key":"fixture:synthetic","messageId":"synthetic","sender":"123@lid","text":"Synthetic customer request"}';
BEGIN
 IF public.ingest_gtr_waha_event('fixture','111@c.us',1,event) IS DISTINCT FROM 'inactive' THEN RAISE EXCEPTION 'old generation accepted'; END IF;
 IF public.ingest_gtr_waha_event('fixture','111@c.us',2,event) IS DISTINCT FROM 'stored' THEN RAISE EXCEPTION 'new generation collided'; END IF;
 IF (SELECT source_generation FROM private.gtr_waha_account_holds WHERE account_id='111@c.us') IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'relink cleared hold'; END IF;
 IF has_table_privilege('service_role','private.gtr_waha_account_holds','DELETE') OR has_table_privilege('service_role','private.gtr_waha_account_holds','UPDATE') THEN RAISE EXCEPTION 'hold is not append-only'; END IF;
END $$;
ROLLBACK;
