-- Durable checkout-mode separation. Existing sessions remain hosted; an Express
-- session can be ready without a browser redirect, but must have a poll URL.
ALTER TABLE public.paynow_provider_sessions
 ADD COLUMN checkout_mode text NOT NULL DEFAULT 'hosted',
 ADD COLUMN mobile_instructions text,
 ADD COLUMN merchant_trace text;
ALTER TABLE public.paynow_provider_sessions
 DROP CONSTRAINT paynow_provider_sessions_check,
 ADD CONSTRAINT paynow_provider_sessions_checkout_mode_check CHECK (checkout_mode IN ('hosted','mobile_express')),
 ADD CONSTRAINT paynow_provider_sessions_mode_fields_check CHECK (
   (checkout_mode='hosted' AND mobile_instructions IS NULL AND merchant_trace IS NULL)
   OR (checkout_mode='mobile_express' AND checkout_url IS NULL AND merchant_trace IS NOT NULL AND merchant_trace=replace(intent_id::text,'-','') AND (mobile_instructions IS NULL OR (length(btrim(mobile_instructions)) BETWEEN 1 AND 1000)))
 ),
 ADD CONSTRAINT paynow_provider_sessions_ready_check CHECK (
   state<>'ready' OR (poll_url IS NOT NULL AND (
     (checkout_mode='hosted' AND checkout_url IS NOT NULL)
     OR (checkout_mode='mobile_express' AND mobile_instructions IS NOT NULL)
   ))
 );
-- Preserve existing server-only RLS and grants. No activation, existing
-- transaction conversion or provider call is performed by this migration.
