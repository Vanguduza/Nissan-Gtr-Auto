-- Explicitly opted-in SMS alerts use the existing durable, deduplicated outbox.
-- No existing reminder or watch is automatically subscribed.
ALTER TABLE public.customer_service_reminders ADD COLUMN notify_sms boolean NOT NULL DEFAULT false,
 ADD COLUMN notification_version uuid NOT NULL DEFAULT gen_random_uuid(),
 ADD COLUMN notified_at timestamptz;
ALTER TABLE public.customer_price_watches ADD COLUMN notify_sms boolean NOT NULL DEFAULT false,
 ADD COLUMN notification_version uuid NOT NULL DEFAULT gen_random_uuid(),
 ADD COLUMN notified_at timestamptz;
GRANT INSERT(notify_sms),UPDATE(notify_sms) ON public.customer_service_reminders,public.customer_price_watches TO authenticated;
CREATE FUNCTION private.reset_storefront_notification() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF NEW.notify_sms IS DISTINCT FROM OLD.notify_sms OR
 (to_jsonb(NEW)->>'target_usd') IS DISTINCT FROM (to_jsonb(OLD)->>'target_usd') OR
 (to_jsonb(NEW)->>'due_date') IS DISTINCT FROM (to_jsonb(OLD)->>'due_date') THEN
  NEW.notification_version:=gen_random_uuid();
  NEW.notified_at:=NULL;
 END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION private.reset_storefront_notification() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER reset_service_reminder_notification BEFORE UPDATE ON public.customer_service_reminders FOR EACH ROW EXECUTE FUNCTION private.reset_storefront_notification();
CREATE TRIGGER reset_price_watch_notification BEFORE UPDATE ON public.customer_price_watches FOR EACH ROW EXECUTE FUNCTION private.reset_storefront_notification();
INSERT INTO public.sms_event_catalog(code,description,category,priority,is_active) VALUES
 ('storefront_service_due','Customer opted-in vehicle service reminder','customer','normal',true),
 ('storefront_price_target','Customer opted-in product target price reached','customer','normal',true)
 ON CONFLICT(code) DO NOTHING;
CREATE FUNCTION private.sweep_storefront_customer_alerts() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r record; n integer:=0; v_event uuid; v_phone text;
BEGIN
 IF NOT pg_try_advisory_xact_lock(1773628432) THEN RETURN 0; END IF;
 FOR r IN
  SELECT a.id,a.notification_version,c.profile_id,u.phone
  FROM public.customer_service_reminders a JOIN public.customers c ON c.id=a.customer_id JOIN auth.users u ON u.id=c.profile_id
  WHERE a.notify_sms AND a.notified_at IS NULL AND NOT a.completed AND a.due_date<=(now() AT TIME ZONE 'Africa/Harare')::date
    AND u.phone_confirmed_at IS NOT NULL AND u.phone ~ '^\+?[1-9][0-9]{7,14}$'
  ORDER BY a.due_date,a.id LIMIT 100 FOR UPDATE OF a SKIP LOCKED
 LOOP
  v_phone:='+'||ltrim(r.phone,'+');
  v_event:=public._enqueue_customer_sms('storefront_service_due','service:'||r.id::text||':'||r.notification_version::text,r.profile_id,v_phone,
   jsonb_build_object('reminder_id',r.id),'GTR Auto: A service reminder is due. Review My Garage at www.nissangtrauto.co.zw.',NULL);
  IF v_event IS NOT NULL THEN UPDATE public.customer_service_reminders SET notified_at=now() WHERE id=r.id; n:=n+1; END IF;
 END LOOP;
 FOR r IN
  SELECT a.id,a.notification_version,c.profile_id,u.phone
  FROM public.customer_price_watches a JOIN public.customers c ON c.id=a.customer_id JOIN auth.users u ON u.id=c.profile_id
  JOIN LATERAL public.list_public_storefront_products(p_id=>a.stock_item_id,p_limit=>1) p ON true
  WHERE a.notify_sms AND a.notified_at IS NULL AND p.qty_saleable>0
   AND u.phone_confirmed_at IS NOT NULL AND u.phone ~ '^\+?[1-9][0-9]{7,14}$'
   AND (CASE WHEN p.discount_kind='percent' THEN round(p.unit_price*(1-least(greatest(p.discount_value,0),100)/100),2) WHEN p.discount_kind='amount' THEN greatest(0,p.unit_price-greatest(p.discount_value,0)) ELSE p.unit_price END)<=a.target_usd
  ORDER BY a.id LIMIT 100 FOR UPDATE OF a SKIP LOCKED
 LOOP
  v_phone:='+'||ltrim(r.phone,'+');
  v_event:=public._enqueue_customer_sms('storefront_price_target','price:'||r.id::text||':'||r.notification_version::text,r.profile_id,v_phone,
   jsonb_build_object('price_watch_id',r.id),'GTR Auto: A watched part reached your target price. Check My Account at www.nissangtrauto.co.zw.',NULL);
  IF v_event IS NOT NULL THEN UPDATE public.customer_price_watches SET notified_at=now() WHERE id=r.id; n:=n+1; END IF;
 END LOOP;
 RETURN n;
END; $$;
REVOKE ALL ON FUNCTION private.sweep_storefront_customer_alerts() FROM PUBLIC,anon,authenticated;
-- Isolated Supabase instances may use pg_cron. Shared self-hosted tenants
-- without the extension use the dedicated native timer shipped in infra/.
DO $$ BEGIN
 IF to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL THEN
  EXECUTE 'SELECT cron.schedule(''storefront-customer-alerts-v1'',''*/15 * * * *'',''SELECT private.sweep_storefront_customer_alerts()'')';
 END IF;
END $$;
NOTIFY pgrst,'reload schema';
