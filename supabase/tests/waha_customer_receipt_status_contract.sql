-- Isolated synthetic customer status contract. No real delivery or data.
BEGIN;
INSERT INTO auth.users VALUES ('00000000-0000-4000-8000-000000000001','263700000000',now());
INSERT INTO public.customers VALUES ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001',true);
INSERT INTO public.sales_invoices(id,customer_id,status,amount_paid) VALUES ('00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000002','posted',10);
INSERT INTO public.receipt_pdf_artifacts(id,document_id,pdf_storage_path,source_amount_paid,signed_url_expires_at,content_sha256,byte_size)
VALUES ('00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000011/'||repeat('a',64)||'.pdf',10,now()+interval '1 day',repeat('a',64),10);
INSERT INTO public.customer_receipt_outbox(id,document_type,document_id,channel,recipient,summary_body,pdf_storage_path,download_url,receipt_pdf_artifact_id)
SELECT '00000000-0000-4000-8000-000000000031','sales_invoice',document_id,'whatsapp','+263700000000','Synthetic',pdf_storage_path,'https://fixture.invalid',id FROM public.receipt_pdf_artifacts;
DO $$ BEGIN
 IF has_function_privilege('anon','public.get_my_waha_receipt(uuid)','EXECUTE') OR has_function_privilege('service_role','public.get_my_waha_receipt(uuid)','EXECUTE') THEN RAISE EXCEPTION 'Unexpected function grants'; END IF;
END $$;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.role='authenticated';
SET LOCAL request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
DO $$ BEGIN
 IF public.get_my_waha_receipt('00000000-0000-4000-8000-000000000011') IS NOT NULL THEN RAISE EXCEPTION 'Inactive configuration exposed'; END IF;
END $$;
RESET ROLE;
INSERT INTO private.gtr_waha_account_binding(session,account_id,generation,enabled) VALUES ('fixture','111@c.us',1,true);
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub='00000000-0000-4000-8000-000000000009';
DO $$ BEGIN
 IF public.get_my_waha_receipt('00000000-0000-4000-8000-000000000011') IS NOT NULL THEN RAISE EXCEPTION 'Cross-customer status disclosed'; END IF;
END $$;
SET LOCAL request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
SET LOCAL request.jwt.claims='{"is_anonymous":true}';
DO $$ BEGIN
 IF public.get_my_waha_receipt('00000000-0000-4000-8000-000000000011') IS NOT NULL THEN RAISE EXCEPTION 'Anonymous status disclosed'; END IF;
END $$;
SET LOCAL request.jwt.claims='{}';
SAVEPOINT legacy_claim_wins;
RESET ROLE;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role='service_role';
DO $$ BEGIN
 IF (SELECT id FROM public.claim_receipt_outbox_batch_v2(1,false,false,true))
   IS DISTINCT FROM '00000000-0000-4000-8000-000000000031'::uuid THEN
   RAISE EXCEPTION 'Legacy worker did not claim pending receipt';
 END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.role='authenticated';
DO $$ BEGIN
 IF public.get_my_waha_receipt('00000000-0000-4000-8000-000000000011') IS NOT NULL
    OR public.request_waha_receipt('00000000-0000-4000-8000-000000000031') IS DISTINCT FROM false THEN
   RAISE EXCEPTION 'Legacy claim was eligible for duplicate WAHA routing';
 END IF;
END $$;
ROLLBACK TO SAVEPOINT legacy_claim_wins;
DO $$ DECLARE v jsonb; BEGIN
 v:=public.get_my_waha_receipt('00000000-0000-4000-8000-000000000011');
 IF v IS DISTINCT FROM '{"state":"available","requestId":"00000000-0000-4000-8000-000000000031","phoneSuffix":"0000","canRequest":true,"canCancel":false}'::jsonb THEN RAISE EXCEPTION 'Invalid availability projection'; END IF;
 IF public.request_waha_receipt('00000000-0000-4000-8000-000000000031') IS DISTINCT FROM true THEN RAISE EXCEPTION 'Request failed'; END IF;
 v:=public.get_my_waha_receipt('00000000-0000-4000-8000-000000000011');
 IF v->>'state' IS DISTINCT FROM 'queued' OR v->>'canCancel' IS DISTINCT FROM 'true' OR v->>'canRequest' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Queued projection failed'; END IF;
END $$;
SAVEPOINT inactive_generation_case;
RESET ROLE;
UPDATE private.gtr_waha_account_binding SET enabled=false WHERE session='fixture' AND generation=1;
SET LOCAL ROLE authenticated;
DO $$ DECLARE v jsonb; BEGIN
 v:=public.get_my_waha_receipt('00000000-0000-4000-8000-000000000011');
 IF v->>'state' IS DISTINCT FROM 'held' OR v->>'canCancel' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Inactive generation did not hold queued receipt'; END IF;
END $$;
ROLLBACK TO SAVEPOINT inactive_generation_case;
SAVEPOINT cancellation_case;
DO $$ BEGIN
 IF public.revoke_waha_receipt('00000000-0000-4000-8000-000000000031') IS DISTINCT FROM true THEN RAISE EXCEPTION 'Cancel failed'; END IF;
 IF public.get_my_waha_receipt('00000000-0000-4000-8000-000000000011')->>'state' IS DISTINCT FROM 'cancelled' THEN RAISE EXCEPTION 'Cancel projection failed'; END IF;
END $$;
ROLLBACK TO SAVEPOINT cancellation_case;
RESET ROLE;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role='service_role';
DO $$ DECLARE c jsonb; BEGIN
 IF EXISTS(SELECT 1 FROM public.claim_receipt_outbox_batch_v2(1,false,false,true)) THEN
   RAISE EXCEPTION 'Legacy worker could claim WAHA-routed receipt';
 END IF;
 c:=public.claim_waha_receipt('fixture','111@c.us',1);
 IF c->>'id' IS DISTINCT FROM '00000000-0000-4000-8000-000000000031' THEN RAISE EXCEPTION 'Missing claim'; END IF;
 IF public.admit_waha_receipt('00000000-0000-4000-8000-000000000031',1,'fixture','111@c.us',1) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Missing admission'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.role='authenticated';
DO $$ DECLARE v jsonb; BEGIN
 v:=public.get_my_waha_receipt('00000000-0000-4000-8000-000000000011');
 IF v->>'state' IS DISTINCT FROM 'processing' OR v->>'canCancel' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Admitted state incorrectly cancellable'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role='service_role';
DO $$ BEGIN
 IF public.finish_waha_receipt('00000000-0000-4000-8000-000000000031',1,'fixture','111@c.us',1,'submitted','synthetic_id') IS DISTINCT FROM true THEN RAISE EXCEPTION 'Completion failed'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.role='authenticated';
DO $$ BEGIN
 IF public.get_my_waha_receipt('00000000-0000-4000-8000-000000000011')->>'state' IS DISTINCT FROM 'submitted' THEN RAISE EXCEPTION 'Submission confused with delivery'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role='service_role';
DO $$ BEGIN
 IF public.ingest_gtr_waha_event('fixture','111@c.us',1,'{"kind":"ack","key":"fixture:synthetic_id:read","messageId":"synthetic_id","stage":"read"}') IS DISTINCT FROM 'stored' THEN RAISE EXCEPTION 'Read acknowledgement failed'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.role='authenticated';
DO $$ BEGIN
 IF public.get_my_waha_receipt('00000000-0000-4000-8000-000000000011')->>'state' IS DISTINCT FROM 'read' THEN RAISE EXCEPTION 'Read projection failed'; END IF;
END $$;
RESET ROLE;
ROLLBACK;
