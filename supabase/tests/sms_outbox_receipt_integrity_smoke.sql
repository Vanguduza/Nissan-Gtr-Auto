-- Disposable seeded Supabase fixture; all changes are rolled back.
BEGIN;
DO $$
DECLARE ev uuid; ev2 uuid; code text; recipient uuid:='a0000000-0000-4000-8000-000000000001';
BEGIN
 SELECT c.code INTO code FROM public.sms_event_catalog c ORDER BY c.code LIMIT 1;
 IF code IS NULL OR NOT EXISTS(SELECT FROM public.profiles WHERE id=recipient) THEN
  RAISE EXCEPTION 'SMS smoke requires seeded admin and event catalogue';
 END IF;
 INSERT INTO public.domain_events(event_code,dedupe_key,payload)
 VALUES(code,'sms-receipt-integrity-fixture-'||gen_random_uuid()::text,'{}') RETURNING id INTO ev;
 INSERT INTO public.domain_events(event_code,dedupe_key,payload)
 VALUES(code,'sms-receipt-integrity-fixture-'||gen_random_uuid()::text,'{}') RETURNING id INTO ev2;
 -- Existing seeded outbox rows cannot compete with the dedicated fixtures.
 UPDATE public.sms_outbox SET status='cancelled' WHERE status IN ('pending','failed','sending');
 INSERT INTO public.sms_outbox(id,domain_event_id,event_code,recipient_user_id,phone_e164,body,status,attempt_count,channel)
 VALUES
 ('f5000000-0000-4000-8000-000000000001',ev,code,recipient,'+263770000001','fixture sms','pending',0,'sms'),
 ('f5000000-0000-4000-8000-000000000002',ev2,code,recipient,'+263770000001','fixture whatsapp','pending',0,'whatsapp');
 IF has_function_privilege('anon','public.claim_sms_outbox_batch_v2(integer,boolean,boolean)','EXECUTE')
 OR has_function_privilege('authenticated','public.finish_sms_outbox_attempt(uuid,integer,text,text,text,text)','EXECUTE')
 OR has_function_privilege('authenticated','public.resolve_sms_outbox_attempt(uuid,integer,text,text,text,text)','EXECUTE')
 THEN RAISE EXCEPTION 'unprivileged outbox RPC grant'; END IF;
END $$;
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.role','service_role',true);
SELECT set_config('request.jwt.claims','{"role":"service_role"}',true);
DO $$
DECLARE
 a uuid:='f5000000-0000-4000-8000-000000000001';
 b uuid:='f5000000-0000-4000-8000-000000000002';
 r public.sms_outbox%ROWTYPE; n integer;
BEGIN
 SELECT * INTO STRICT r FROM public.claim_sms_outbox_batch_v2(1,false,true);
 IF r.id<>b OR r.attempt_count<>1 THEN RAISE EXCEPTION 'wrong channel claim'; END IF;
 IF NOT public.finish_sms_outbox_attempt(b,1,'uncertain',NULL,NULL,'fixture uncertain') THEN RAISE EXCEPTION 'quarantine failed'; END IF;
 SELECT count(*) INTO n FROM public.claim_sms_outbox_batch_v2(1,false,true);
 IF n<>0 THEN RAISE EXCEPTION 'uncertain row replayed'; END IF;
 SELECT * INTO STRICT r FROM public.claim_sms_outbox_batch_v2(1,true,false);
 IF r.id<>a OR r.attempt_count<>1 THEN RAISE EXCEPTION 'wrong SMS claim'; END IF;
 IF public.finish_sms_outbox_attempt(a,2,'submitted','sms','fixture wrong attempt') THEN RAISE EXCEPTION 'wrong attempt accepted'; END IF;
 BEGIN
  PERFORM public.finish_sms_outbox_attempt(a,1,'submitted','sms',NULL);
  RAISE EXCEPTION 'missing provider receipt accepted';
 EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
 END;
 IF NOT public.finish_sms_outbox_attempt(a,1,'submitted','sms','fixture-receipt') THEN RAISE EXCEPTION 'valid receipt failed'; END IF;
 IF NOT public.finish_sms_outbox_attempt(a,1,'submitted','sms','fixture-receipt') OR
 public.finish_sms_outbox_attempt(a,1,'submitted','sms','different-receipt')
 THEN RAISE EXCEPTION 'receipt idempotence failed'; END IF;
 IF NOT public.resolve_sms_outbox_attempt(b,1,'not_submitted','fixture-proof-001') THEN RAISE EXCEPTION 'reconciliation failed'; END IF;
 SELECT * INTO STRICT r FROM public.claim_sms_outbox_batch_v2(1,true,true);
 IF r.id<>b OR r.attempt_count<>2 THEN RAISE EXCEPTION 'reconciled retry failed'; END IF;
 IF NOT public.finish_sms_outbox_attempt(b,2,'rejected') THEN RAISE EXCEPTION 'rejection persistence failed'; END IF;
 SELECT count(*) INTO n FROM public.claim_sms_outbox_batch_v2(1,true,true);
 IF n<>0 THEN RAISE EXCEPTION 'retry cooldown failed'; END IF;
 UPDATE public.sms_outbox SET status='sending',claimed_at=now()-interval '16 minutes',retry_not_before=NULL WHERE id=b;
 SELECT count(*) INTO n FROM public.claim_sms_outbox_batch_v2(1,true,true);
 IF n<>0 OR NOT EXISTS(SELECT FROM public.sms_outbox WHERE id=b AND requires_reconciliation AND status='failed')
 THEN RAISE EXCEPTION 'expired claim quarantine failed'; END IF;
 IF public.drain_sms_outbox_batch(100,true)<>0 THEN RAISE EXCEPTION 'stub touched quarantined row'; END IF;
 RAISE NOTICE 'PASS SMS outbox exact attempt, receipt, role, channel, cooldown and uncertain quarantine';
END $$;
RESET ROLE;
ROLLBACK;

