-- Standing consent reserves the WAHA route before a legacy worker can claim it.
BEGIN;
INSERT INTO auth.users (id,phone,phone_confirmed_at)
VALUES ('00000000-0000-4000-8000-000000000001','263700000000',now());
INSERT INTO public.customers VALUES
('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001',true);
INSERT INTO private.gtr_waha_account_binding(session,account_id,generation,enabled)
VALUES ('fixture','111@c.us',1,true);
INSERT INTO private.gtr_waha_customer_links(customer_user_id,session,account_id,generation,sender,proof_event_key)
VALUES ('00000000-0000-4000-8000-000000000001','fixture','111@c.us',1,'263700000000@c.us','fixture:proof');
INSERT INTO public.sales_invoices(id,customer_id,status,amount_paid)
SELECT ('00000000-0000-4000-8000-00000000001'||i)::uuid,
  '00000000-0000-4000-8000-000000000002','posted',10 FROM generate_series(1,3) i;

INSERT INTO public.customer_receipt_outbox(id,document_type,document_id,channel,recipient,summary_body)
VALUES ('00000000-0000-4000-8000-000000000031','sales_invoice','00000000-0000-4000-8000-000000000011','whatsapp','+263700000000','Before consent');
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.role='authenticated';
SET LOCAL request.jwt.claim.sub='00000000-0000-4000-8000-000000000009';
DO $$ BEGIN
  IF public.set_my_gtr_waha_receipt_preference(true) THEN RAISE EXCEPTION 'Unverified customer enabled standing consent'; END IF;
END $$;
SET LOCAL request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
DO $$ BEGIN
  IF public.get_my_gtr_waha_receipt_preference() THEN RAISE EXCEPTION 'Link did not require express consent'; END IF;
  IF NOT public.set_my_gtr_waha_receipt_preference(true)
    OR NOT public.set_my_gtr_waha_receipt_preference(true) THEN RAISE EXCEPTION 'Consent failed or was not idempotent'; END IF;
END $$;
DO $$ BEGIN
  IF NOT public.set_my_gtr_waha_receipt_preference(false) THEN RAISE EXCEPTION 'Opt out failed'; END IF;
  IF public.get_my_gtr_waha_receipt_preference() THEN RAISE EXCEPTION 'Opt out did not withdraw consent'; END IF;
  IF NOT public.set_my_gtr_waha_receipt_preference(true) THEN RAISE EXCEPTION 'Fresh explicit opt in failed'; END IF;
END $$;

RESET ROLE;
-- A newly restricted account must not silently move the selected receipt
-- onto the existing Meta worker. Other channels remain on their existing route.
INSERT INTO private.gtr_waha_event_inbox(session,account_id,generation,event_key,event)
VALUES ('fixture','111@c.us',1,'fixture:hold','{"kind":"hold","key":"fixture:hold"}');
INSERT INTO private.gtr_waha_account_holds(account_id,first_held_at,source_session,source_generation,source_event_key)
VALUES ('111@c.us',now(),'fixture',1,'fixture:hold') ON CONFLICT DO NOTHING;
INSERT INTO public.customer_receipt_outbox(id,document_type,document_id,channel,recipient,summary_body)
VALUES
 ('00000000-0000-4000-8000-000000000032','sales_invoice','00000000-0000-4000-8000-000000000012','whatsapp','+263700000000','Consented receipt'),
 ('00000000-0000-4000-8000-000000000033','sales_invoice','00000000-0000-4000-8000-000000000012','email','fixture@example.invalid','Unchanged email');
DO $$ BEGIN
  IF (SELECT whatsapp_transport FROM public.customer_receipt_outbox WHERE id='00000000-0000-4000-8000-000000000031') IS NOT NULL
    OR (SELECT whatsapp_transport FROM public.customer_receipt_outbox WHERE id='00000000-0000-4000-8000-000000000033') IS NOT NULL
    OR (SELECT whatsapp_transport FROM public.customer_receipt_outbox WHERE id='00000000-0000-4000-8000-000000000032') IS DISTINCT FROM 'waha_gows'
  THEN RAISE EXCEPTION 'Outbox routing escaped the explicit receipt preference'; END IF;
END $$;
INSERT INTO public.receipt_pdf_artifacts(id,document_id,pdf_storage_path,source_amount_paid,signed_url_expires_at,content_sha256,byte_size)
SELECT ('00000000-0000-4000-8000-00000000002'||i)::uuid, id,
  id::text||'/'||repeat('a',64)||'.pdf',10,now()+interval '1 day',repeat('a',64),10
FROM generate_series(1,2) i JOIN public.sales_invoices ON id=('00000000-0000-4000-8000-00000000001'||i)::uuid;
UPDATE public.customer_receipt_outbox o
SET pdf_storage_path=a.pdf_storage_path,download_url='https://fixture.invalid',receipt_pdf_artifact_id=a.id
FROM public.receipt_pdf_artifacts a WHERE a.document_id=o.document_id AND o.channel='whatsapp';
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role='service_role';
DO $$ BEGIN
  IF (SELECT array_agg(id) FROM public.claim_receipt_outbox_batch_v2(10,false,false,true))
    IS DISTINCT FROM ARRAY['00000000-0000-4000-8000-000000000031'::uuid] THEN
    RAISE EXCEPTION 'Legacy worker received an explicitly selected WAHA outbox';
  END IF;
END $$;

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.role='authenticated';
DO $$ BEGIN
  IF NOT public.revoke_my_gtr_waha_customer_link() THEN RAISE EXCEPTION 'Link revocation failed'; END IF;
  IF public.get_my_gtr_waha_receipt_preference() THEN RAISE EXCEPTION 'Standing consent remained visible'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM private.gtr_waha_receipt_routes r
    WHERE r.outbox_id='00000000-0000-4000-8000-000000000032' AND r.state='revoked' AND r.revoked_at IS NOT NULL)
  THEN RAISE EXCEPTION 'Link revocation left a preference receipt pending'; END IF;
END $$;
ROLLBACK;
