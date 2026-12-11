-- Opt-in, generic exception SMS through the existing receipt-qualified outbox.
-- No existing monitor is opted in. Never include business values in an external alert.
ALTER TABLE private.bi_monitor_rules ADD COLUMN sms_recipient text CHECK(sms_recipient IS NULL OR sms_recipient ~ '^\+[1-9][0-9]{7,14}$');
ALTER TABLE private.bi_monitor_runs ADD COLUMN sms_enqueue_status text NOT NULL DEFAULT 'not_requested' CHECK(sms_enqueue_status IN ('not_requested','queued','recipient_unavailable','failed'));
ALTER TABLE private.bi_monitor_runs ADD COLUMN sms_event_id uuid;
INSERT INTO public.sms_event_catalog(code,description,category,priority,is_active) VALUES('bi_exception_attention','Opted-in staff BI exception reminder','staff','normal',true) ON CONFLICT(code) DO NOTHING;
CREATE FUNCTION private.bi_verified_phone(p_owner uuid) RETURNS text LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT '+'||ltrim(u.phone,'+') FROM auth.users u WHERE u.id=p_owner AND u.phone_confirmed_at IS NOT NULL AND u.phone ~ '^\+?[1-9][0-9]{7,14}$';
$$;
REVOKE ALL ON FUNCTION private.bi_verified_phone(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.set_staff_bi_monitor_sms(p_id uuid,p_enabled boolean) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r private.bi_monitor_rules%ROWTYPE; phone text;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_staff() OR NOT private.bi_monitor_owner_allowed(auth.uid()) OR p_enabled IS NULL THEN RAISE EXCEPTION 'active administrator required'; END IF;
 SELECT * INTO r FROM private.bi_monitor_rules WHERE id=p_id AND owner_id=auth.uid() FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF p_enabled THEN
  PERFORM private.bi_workspace_access(r.scope,now()-interval '1 day',now(),r.warehouse_id);
  IF r.change_metric IS NULL AND jsonb_array_length(coalesce(r.query->'having','[]'))=0 THEN RAISE EXCEPTION 'exception monitor required'; END IF;
  phone:=private.bi_verified_phone(r.owner_id);
  IF phone IS NULL THEN RAISE EXCEPTION 'verified account phone required'; END IF;
 END IF;
 UPDATE private.bi_monitor_rules SET sms_recipient=phone WHERE id=r.id;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.set_staff_bi_monitor_sms(uuid,boolean) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.set_staff_bi_monitor_sms(uuid,boolean) TO authenticated;
CREATE FUNCTION private.bi_enqueue_exception_sms() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r private.bi_monitor_rules%ROWTYPE; event_id uuid; state text;
BEGIN
 IF NEW.status<>'attention' THEN RETURN NEW; END IF;
 SELECT * INTO r FROM private.bi_monitor_rules WHERE id=NEW.rule_id;
 IF NOT FOUND OR NOT r.enabled OR r.sms_recipient IS NULL THEN RETURN NEW; END IF;
 IF NOT private.bi_monitor_owner_allowed(r.owner_id) OR private.bi_verified_phone(r.owner_id) IS DISTINCT FROM r.sms_recipient THEN
  state:='recipient_unavailable';
 ELSE
  BEGIN
   event_id:=public._enqueue_customer_sms('bi_exception_attention','bi-run:'||NEW.id::text,r.owner_id,r.sms_recipient,jsonb_build_object('rule_id',r.id,'run_id',NEW.id),'GTR Auto: A scheduled business analysis needs your attention. Sign in at www.nissangtrauto.co.zw to review it.',NULL);
   state:=CASE WHEN event_id IS NULL THEN 'failed' ELSE 'queued' END;
  EXCEPTION WHEN OTHERS THEN state:='failed'; END;
 END IF;
 UPDATE private.bi_monitor_runs SET sms_enqueue_status=state,sms_event_id=event_id WHERE id=NEW.id;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.bi_enqueue_exception_sms() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER bi_monitor_exception_sms AFTER INSERT ON private.bi_monitor_runs FOR EACH ROW EXECUTE FUNCTION private.bi_enqueue_exception_sms();
CREATE OR REPLACE FUNCTION public.list_staff_bi_monitors(p_scope text,p_warehouse_id uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_staff() OR NOT private.bi_monitor_owner_allowed(auth.uid()) THEN RAISE EXCEPTION 'active administrator required'; END IF;
 PERFORM private.bi_workspace_access(p_scope,now()-interval '1 day',now(),p_warehouse_id);
 RETURN (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.created_at DESC),'[]') FROM (SELECT r.id,r.title,r.cadence,r.lookback_days,r.change_metric,r.change_pct,r.enabled,r.next_run,r.created_at,
 r.sms_recipient IS NOT NULL AS notify_sms, private.bi_verified_phone(r.owner_id) IS NOT NULL AS sms_phone_verified,
 r.sms_recipient IS NOT NULL AND r.sms_recipient IS NOT DISTINCT FROM private.bi_verified_phone(r.owner_id) AS sms_recipient_ready,
 r.change_metric IS NOT NULL OR jsonb_array_length(coalesce(r.query->'having','[]'))>0 AS is_exception_monitor,
 (SELECT jsonb_build_object('id',a.id,'status',a.status,'ran_at',a.ran_at,'alerts',a.alerts,'sms_status',CASE WHEN o.requires_reconciliation THEN 'reconciliation_required' WHEN o.status::text='sent' THEN 'provider_submitted' ELSE coalesce(o.status::text,a.sms_enqueue_status) END) FROM private.bi_monitor_runs a LEFT JOIN public.sms_outbox o ON o.domain_event_id=a.sms_event_id AND o.recipient_user_id=r.owner_id AND o.event_code='bi_exception_attention' WHERE a.rule_id=r.id ORDER BY a.ran_at DESC,a.id DESC LIMIT 1) AS latest FROM private.bi_monitor_rules r WHERE r.owner_id=auth.uid() AND r.scope=p_scope AND r.warehouse_id IS NOT DISTINCT FROM p_warehouse_id)x);
END $$;
REVOKE ALL ON FUNCTION public.list_staff_bi_monitors(text,uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.list_staff_bi_monitors(text,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
