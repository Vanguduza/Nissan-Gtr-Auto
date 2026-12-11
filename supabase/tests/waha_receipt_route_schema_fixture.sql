-- Minimal synthetic business schema for the isolated receipt-route contract.
-- No production data, secrets, or network access. Requires pre-created auth and private schemas.
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT COALESCE(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb)
$$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(auth.jwt()->>'role',nullif(current_setting('request.jwt.claim.role',true),''))
$$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT coalesce(auth.jwt()->>'sub',nullif(current_setting('request.jwt.claim.sub',true),''))::uuid
$$;
CREATE TABLE auth.users(id uuid PRIMARY KEY,phone text,phone_confirmed_at timestamptz,email_confirmed_at timestamptz);
CREATE TABLE public.customers(id uuid PRIMARY KEY,profile_id uuid,whatsapp_receipts boolean NOT NULL);
CREATE TABLE public.sales_invoices(id uuid PRIMARY KEY,customer_id uuid,status text,amount_paid numeric);
CREATE TYPE public.receipt_channel AS ENUM ('sms','email','whatsapp');
CREATE TYPE public.receipt_outbox_status AS ENUM ('pending','rendering','sending','sent','failed','cancelled');
CREATE TABLE public.receipt_pdf_artifacts(id uuid PRIMARY KEY,document_id uuid,pdf_storage_path text,source_amount_paid numeric,signed_url_expires_at timestamptz,content_sha256 text,byte_size integer);
CREATE TABLE public.customer_receipt_outbox(id uuid PRIMARY KEY,document_type text,document_id uuid,channel public.receipt_channel,recipient text,summary_body text,pdf_storage_path text,download_url text,status public.receipt_outbox_status NOT NULL DEFAULT 'pending',attempt_count integer NOT NULL DEFAULT 0,last_error text,created_at timestamptz NOT NULL DEFAULT now(),sent_at timestamptz,receipt_pdf_artifact_id uuid,claimed_at timestamptz,delivery_disposition text,provider_message_id text,next_attempt_at timestamptz, UNIQUE(document_id,channel));
-- Minimal stand-in for the production chat-role helper. The disposable
-- PostgREST fixture alone signs this synthetic role claim.
CREATE TYPE public.staff_role AS ENUM ('admin', 'sales', 'warehouse');
CREATE FUNCTION public._chat_staff_roles() RETURNS public.staff_role[]
LANGUAGE sql IMMUTABLE AS $$ SELECT ARRAY['admin', 'sales', 'warehouse']::public.staff_role[] $$;
CREATE FUNCTION public.has_staff_role(roles public.staff_role[]) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT auth.jwt()->>'fixture_staff_role' = ANY(roles::text[])
$$;
