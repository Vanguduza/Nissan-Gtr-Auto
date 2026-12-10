BEGIN;
DO $$ BEGIN
 IF has_function_privilege('anon','private.sweep_storefront_customer_alerts()','EXECUTE') OR has_function_privilege('authenticated','private.sweep_storefront_customer_alerts()','EXECUTE') THEN RAISE EXCEPTION 'public alert dispatcher exposed'; END IF;
 IF has_column_privilege('authenticated','public.customer_price_watches','notified_at','UPDATE') OR has_column_privilege('authenticated','public.customer_service_reminders','notification_version','UPDATE') THEN RAISE EXCEPTION 'notification evidence writable'; END IF;
 IF to_regclass('cron.job') IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM cron.job WHERE jobname='storefront-customer-alerts-v1' AND active) THEN RAISE EXCEPTION 'missing alert scheduler'; END IF;
 END IF;
 IF (SELECT count(*) FROM public.sms_event_catalog WHERE code IN ('storefront_service_due','storefront_price_target') AND is_active)<>2 THEN RAISE EXCEPTION 'missing event catalog'; END IF;
END $$;
-- Isolated seeded customer. Only transactional outbox rows, never provider calls.
DO $$
DECLARE v_profile uuid:='c0000000-0000-4000-8000-0000000000a1'; v_customer uuid;
 v_due uuid; v_optout uuid; v_watch uuid; v_item uuid:=gen_random_uuid();
BEGIN
 SELECT id INTO STRICT v_customer FROM public.customers WHERE profile_id=v_profile ORDER BY created_at LIMIT 1;
 UPDATE auth.users SET phone='263700000019',phone_confirmed_at=now() WHERE id=v_profile;
 INSERT INTO public.customer_service_reminders(customer_id,title,due_date,notify_sms) VALUES(v_customer,'Service fixture',CURRENT_DATE-1,true) RETURNING id INTO v_due;
 INSERT INTO public.customer_service_reminders(customer_id,title,due_date,notify_sms) VALUES(v_customer,'Opt-out fixture',CURRENT_DATE-1,false) RETURNING id INTO v_optout;
 INSERT INTO public.stock_items(id,oem_part_number,description,base_uom_id) VALUES(v_item,'ALERT-TEST-'||left(v_item::text,20),'Alert fixture',(SELECT id FROM public.uoms WHERE code='EA'));
 INSERT INTO public.price_list_items(price_list_id,stock_item_id,unit_price) VALUES((SELECT id FROM public.price_lists WHERE code='RETAIL'),v_item,25);
 INSERT INTO public.stock_levels(stock_item_id,warehouse_id,quantity,unit_cost) VALUES(v_item,(SELECT id FROM public.warehouses WHERE code='MAIN'),3,10);
 INSERT INTO public.customer_price_watches(customer_id,stock_item_id,target_usd,notify_sms) VALUES(v_customer,v_item,30,true) RETURNING id INTO v_watch;
 PERFORM private.sweep_storefront_customer_alerts();
 PERFORM private.sweep_storefront_customer_alerts();
 IF (SELECT count(*) FROM public.domain_events WHERE event_code='storefront_service_due' AND payload->>'reminder_id'=v_due::text)<>1 THEN RAISE EXCEPTION 'due reminder not deduplicated'; END IF;
 IF EXISTS(SELECT 1 FROM public.domain_events WHERE event_code='storefront_service_due' AND payload->>'reminder_id'=v_optout::text) THEN RAISE EXCEPTION 'opt-out reminder queued'; END IF;
 IF (SELECT count(*) FROM public.domain_events WHERE event_code='storefront_price_target' AND payload->>'price_watch_id'=v_watch::text)<>1 THEN RAISE EXCEPTION 'price alert not deduplicated'; END IF;
 IF (SELECT count(*) FROM public.sms_outbox s JOIN public.domain_events e ON e.id=s.domain_event_id WHERE e.payload->>'reminder_id'=v_due::text OR e.payload->>'price_watch_id'=v_watch::text)<>2 THEN RAISE EXCEPTION 'expected two durable alert outbox records'; END IF;
END $$;
ROLLBACK;
