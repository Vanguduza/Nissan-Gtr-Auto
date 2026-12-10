-- gtr_prod publishes all tables to Realtime. A stable identity is necessary
-- for the quota expiry DELETE, without changing publication or tenant settings.
ALTER TABLE private.storefront_assistant_usage
 ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY;
NOTIFY pgrst, 'reload schema';
