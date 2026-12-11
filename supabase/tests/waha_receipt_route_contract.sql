-- Synthetic transaction; requires the inbox and receipt-route migrations.
BEGIN;
INSERT INTO auth.users VALUES ('00000000-0000-4000-8000-000000000001','263700000000',now());
INSERT INTO public.customers VALUES ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001',true);
INSERT INTO private.gtr_waha_account_binding(session,account_id,generation,enabled) VALUES ('fixture','111@c.us',1,true),('fixture','111@c.us',2,false);
INSERT INTO public.sales_invoices(id,customer_id,status,amount_paid)
SELECT ('00000000-0000-4000-8000-00000000001'||n)::uuid,'00000000-0000-4000-8000-000000000002','posted',10 FROM generate_series(1,4) n;
INSERT INTO public.receipt_pdf_artifacts(id,document_id,pdf_storage_path,source_amount_paid,signed_url_expires_at,content_sha256,byte_size)
SELECT ('00000000-0000-4000-8000-00000000002'||n)::uuid,('00000000-0000-4000-8000-00000000001'||n)::uuid,'00000000-0000-4000-8000-00000000001'||n||'/'||repeat('a',64)||'.pdf',10,now()+interval '1 day',repeat('a',64),10 FROM generate_series(1,4) n;
INSERT INTO public.customer_receipt_outbox(id,document_type,document_id,channel,recipient,summary_body,pdf_storage_path,download_url,receipt_pdf_artifact_id,created_at)
SELECT ('00000000-0000-4000-8000-00000000003'||n)::uuid,'sales_invoice',document_id,'whatsapp','+263700000000','Synthetic',pdf_storage_path,'https://fixture.invalid',id,now()+n*interval '1 second'
FROM public.receipt_pdf_artifacts CROSS JOIN LATERAL (SELECT right(id::text,1)::integer n) seq;
DO $$ BEGIN
 IF has_function_privilege('anon','public.request_waha_receipt(uuid)','EXECUTE') OR has_function_privilege('authenticated','public.claim_waha_receipt(text,text,bigint)','EXECUTE') OR has_function_privilege('authenticated','public.admit_waha_receipt(uuid,integer,text,text,bigint)','EXECUTE') OR has_function_privilege('authenticated','public.finish_waha_receipt(uuid,integer,text,text,bigint,text,text)','EXECUTE') THEN RAISE EXCEPTION 'Unexpected RPC grants'; END IF;
END $$;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.role='authenticated';
SET LOCAL request.jwt.claim.sub='00000000-0000-4000-8000-000000000009';
DO $$ BEGIN IF public.request_waha_receipt('00000000-0000-4000-8000-000000000031') IS DISTINCT FROM false THEN RAISE EXCEPTION 'Wrong customer admitted'; END IF; END $$;
SET LOCAL request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
DO $$ BEGIN
 FOR n IN 1..4 LOOP
  IF public.request_waha_receipt(('00000000-0000-4000-8000-00000000003'||n)::uuid) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Request failed %',n; END IF;
 END LOOP;
 IF public.request_waha_receipt('00000000-0000-4000-8000-000000000031') IS DISTINCT FROM false THEN RAISE EXCEPTION 'Duplicate route request'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role='service_role';
DO $$ DECLARE c jsonb; id uuid:='00000000-0000-4000-8000-000000000031'; BEGIN
 IF public.claim_waha_receipt('fixture','111@c.us',2) IS NOT NULL THEN RAISE EXCEPTION 'Inactive generation'; END IF;
 IF EXISTS(SELECT 1 FROM public.claim_receipt_outbox_batch_v2(10,true,true,true)) THEN RAISE EXCEPTION 'Legacy v2 claimed pinned receipt'; END IF;
 IF EXISTS(SELECT 1 FROM public.claim_receipt_outbox_batch(10)) THEN RAISE EXCEPTION 'Legacy v1 claimed pinned receipt'; END IF;
 IF public.process_receipt_outbox_batch(10,true)<>0 THEN RAISE EXCEPTION 'Legacy stub claimed pinned receipt'; END IF;
 c:=public.claim_waha_receipt('fixture','111@c.us',1);
 IF c->>'id' IS DISTINCT FROM id::text OR c->>'generation' IS DISTINCT FROM '1' OR c->>'artifactSha256' IS DISTINCT FROM repeat('a',64) THEN RAISE EXCEPTION 'Wrong claim'; END IF;
 IF public.claim_waha_receipt('fixture','111@c.us',1) IS NOT NULL THEN RAISE EXCEPTION 'Second account claim'; END IF;
 IF public.finish_waha_receipt(id,1,'fixture','111@c.us',1,'submitted','test_id') IS DISTINCT FROM false THEN RAISE EXCEPTION 'Submitted without admission'; END IF;
 IF public.admit_waha_receipt(id,1,'fixture','111@c.us',2) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Wrong generation admitted'; END IF;
 IF public.admit_waha_receipt(id,1,'fixture','111@c.us',1) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Admission failed'; END IF;
 IF public.admit_waha_receipt(id,1,'fixture','111@c.us',1) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Admission repeated'; END IF;
 IF public.finish_receipt_outbox_attempt(id,1,'submitted','wrong','') IS DISTINCT FROM false THEN RAISE EXCEPTION 'Legacy completion modified pinned receipt'; END IF;
 IF public.finish_waha_receipt(id,1,'fixture','111@c.us',1,'submitted','test_id') IS DISTINCT FROM true THEN RAISE EXCEPTION 'Completion failed'; END IF;
 IF public.finish_waha_receipt(id,1,'fixture','111@c.us',1,'submitted','test_id') IS DISTINCT FROM true THEN RAISE EXCEPTION 'Completion not idempotent'; END IF;
 IF public.ingest_gtr_waha_event('fixture','111@c.us',1,'{"kind":"ack","key":"fixture:test_id:read","messageId":"test_id","stage":"read"}') IS DISTINCT FROM 'stored' THEN RAISE EXCEPTION 'Ack failed'; END IF;
 c:=public.claim_waha_receipt('fixture','111@c.us',1);
 IF c->>'id' IS DISTINCT FROM '00000000-0000-4000-8000-000000000032' THEN RAISE EXCEPTION 'Second receipt not claimed'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN IF (SELECT acknowledgement FROM private.gtr_waha_receipt_delivery WHERE outbox_id='00000000-0000-4000-8000-000000000031') IS DISTINCT FROM 'read' THEN RAISE EXCEPTION 'Ack not correlated'; END IF; END $$;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.role='authenticated';
DO $$ BEGIN IF public.revoke_waha_receipt('00000000-0000-4000-8000-000000000032') IS DISTINCT FROM true THEN RAISE EXCEPTION 'Revocation failed'; END IF; END $$;
RESET ROLE;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role='service_role';
DO $$ DECLARE c jsonb; id uuid:='00000000-0000-4000-8000-000000000032'; BEGIN
 IF public.admit_waha_receipt(id,1,'fixture','111@c.us',1) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Revoked claim admitted'; END IF;
 IF public.finish_waha_receipt(id,1,'fixture','111@c.us',1,'hold',NULL) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Hold completion failed'; END IF;
END $$;
SAVEPOINT recover_expired_claim;
DO $$ BEGIN
 IF public.claim_waha_receipt('fixture','111@c.us',1)->>'attempt' IS DISTINCT FROM '1'
 THEN RAISE EXCEPTION 'Initial lease failed'; END IF;
END $$;
RESET ROLE;
UPDATE private.gtr_waha_receipt_routes SET claim_at=now()-interval '2 minutes 1 second'
WHERE outbox_id='00000000-0000-4000-8000-000000000033';
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"role":"authenticated","fixture_staff_role":"sales"}';
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.get_gtr_waha_staff_queue_health()
  WHERE expired_pre_admission=1 AND overdue_admitted=0 AND uncertain_receipts=0)
 THEN RAISE EXCEPTION 'Expired pre-admission lease was not classified correctly'; END IF;
END $$;
SET LOCAL request.jwt.claims='{}';
SET LOCAL ROLE service_role;
DO $$ DECLARE c jsonb; id uuid:='00000000-0000-4000-8000-000000000033'; BEGIN
 IF public.admit_waha_receipt(id,1,'fixture','111@c.us',1) IS DISTINCT FROM false
 THEN RAISE EXCEPTION 'Expired lease admitted'; END IF;
 c:=public.claim_waha_receipt('fixture','111@c.us',1);
 IF c->>'id' IS DISTINCT FROM id::text OR c->>'attempt' IS DISTINCT FROM '2'
 THEN RAISE EXCEPTION 'Expired lease did not recover with a new fence'; END IF;
 IF public.admit_waha_receipt(id,1,'fixture','111@c.us',1) IS DISTINCT FROM false
   OR public.finish_waha_receipt(id,1,'fixture','111@c.us',1,'hold',NULL) IS DISTINCT FROM false
 THEN RAISE EXCEPTION 'Stale worker changed the recovered lease'; END IF;
 IF public.admit_waha_receipt(id,2,'fixture','111@c.us',1) IS DISTINCT FROM true
 THEN RAISE EXCEPTION 'Recovered lease did not admit'; END IF;
END $$;
RESET ROLE;
UPDATE private.gtr_waha_receipt_routes SET claim_at=now()-interval '10 minutes',
  admitted_at=now()-interval '9 minutes'
WHERE outbox_id='00000000-0000-4000-8000-000000000033';
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims='{"role":"authenticated","fixture_staff_role":"sales"}';
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.get_gtr_waha_staff_queue_health()
  WHERE expired_pre_admission=0 AND overdue_admitted=1 AND uncertain_receipts=0)
 THEN RAISE EXCEPTION 'Expired admitted lease was not classified correctly'; END IF;
END $$;
SET LOCAL request.jwt.claims='{}';
SET LOCAL ROLE service_role;
DO $$ BEGIN
 IF public.claim_waha_receipt('fixture','111@c.us',1) IS NOT NULL
 THEN RAISE EXCEPTION 'Expired admitted lease allowed another claim'; END IF;
END $$;
ROLLBACK TO SAVEPOINT recover_expired_claim;

SAVEPOINT recover_claim_limit;
DO $$ BEGIN
 IF public.claim_waha_receipt('fixture','111@c.us',1)->>'attempt' IS DISTINCT FROM '1'
 THEN RAISE EXCEPTION 'Initial lease failed'; END IF;
END $$;
RESET ROLE;
UPDATE private.gtr_waha_receipt_routes SET attempt=3,claim_at=now()-interval '2 minutes 1 second'
WHERE outbox_id='00000000-0000-4000-8000-000000000033';
UPDATE public.customer_receipt_outbox SET attempt_count=3
WHERE id='00000000-0000-4000-8000-000000000033';
SET LOCAL ROLE service_role;
DO $$ BEGIN
 IF public.claim_waha_receipt('fixture','111@c.us',1)->>'id'
   IS DISTINCT FROM '00000000-0000-4000-8000-000000000034'
 THEN RAISE EXCEPTION 'Exhausted lease prevented other pending work'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF NOT EXISTS(
   SELECT 1 FROM private.gtr_waha_receipt_routes r JOIN public.customer_receipt_outbox x ON x.id=r.outbox_id
   WHERE x.id='00000000-0000-4000-8000-000000000033'
     AND r.state='held' AND x.status='failed' AND x.delivery_disposition='rejected' AND x.attempt_count=3
 ) THEN RAISE EXCEPTION 'Exhausted lease did not enter review state'; END IF;
END $$;
ROLLBACK TO SAVEPOINT recover_claim_limit;
SAVEPOINT uncertain_case;
DO $$ DECLARE c jsonb; id uuid:='00000000-0000-4000-8000-000000000033'; BEGIN
 c:=public.claim_waha_receipt('fixture','111@c.us',1);
 IF c->>'id' IS DISTINCT FROM id::text THEN RAISE EXCEPTION 'Third receipt not claimed'; END IF;
 IF public.admit_waha_receipt(id,1,'fixture','111@c.us',1) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Admission failed'; END IF;
 IF public.finish_waha_receipt(id,1,'fixture','111@c.us',1,'uncertain',NULL) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Uncertain completion failed'; END IF;
 IF public.claim_waha_receipt('fixture','111@c.us',1) IS NOT NULL THEN RAISE EXCEPTION 'Uncertain route allowed new claim'; END IF;
 IF public.finish_waha_receipt(id,1,'fixture','111@c.us',1,'submitted','late_id') IS DISTINCT FROM false THEN RAISE EXCEPTION 'Uncertain route silently rewritten'; END IF;
END $$;
ROLLBACK TO SAVEPOINT uncertain_case;
DO $$ DECLARE c jsonb; BEGIN
 c:=public.claim_waha_receipt('fixture','111@c.us',1);
 IF c->>'id' IS DISTINCT FROM '00000000-0000-4000-8000-000000000033' THEN RAISE EXCEPTION 'Third receipt not claimed'; END IF;
 IF public.ingest_gtr_waha_event('fixture','111@c.us',1,'{"kind":"hold","key":"fixture:evt_hold"}') IS DISTINCT FROM 'stored' THEN RAISE EXCEPTION 'Hold event failed'; END IF;
 IF public.admit_waha_receipt('00000000-0000-4000-8000-000000000033',1,'fixture','111@c.us',1) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Restricted account admitted'; END IF;
 IF public.finish_waha_receipt('00000000-0000-4000-8000-000000000033',1,'fixture','111@c.us',1,'hold',NULL) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Restricted completion failed'; END IF;
 IF public.claim_waha_receipt('fixture','111@c.us',1) IS NOT NULL THEN RAISE EXCEPTION 'Restricted account claimed next receipt'; END IF;
END $$;
RESET ROLE;
ROLLBACK;
