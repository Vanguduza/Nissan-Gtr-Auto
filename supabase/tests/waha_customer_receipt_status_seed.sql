-- Synthetic owner, invoice and pending WhatsApp receipt. Disposable tests only.
INSERT INTO auth.users VALUES ('00000000-0000-4000-8000-000000000001','263700000000',now());
INSERT INTO public.customers VALUES ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001',true);
INSERT INTO public.sales_invoices(id,customer_id,status,amount_paid) VALUES ('00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000002','posted',10);
INSERT INTO public.receipt_pdf_artifacts(id,document_id,pdf_storage_path,source_amount_paid,signed_url_expires_at,content_sha256,byte_size)
VALUES ('00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000011/'||repeat('a',64)||'.pdf',10,now()+interval '1 day',repeat('a',64),10);
INSERT INTO public.customer_receipt_outbox(id,document_type,document_id,channel,recipient,summary_body,pdf_storage_path,download_url,receipt_pdf_artifact_id)
SELECT '00000000-0000-4000-8000-000000000031','sales_invoice',document_id,'whatsapp','+263700000000','Synthetic',pdf_storage_path,'https://fixture.invalid',id FROM public.receipt_pdf_artifacts;
