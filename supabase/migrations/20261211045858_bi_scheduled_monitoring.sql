-- Retain the full validated BI executor privately; only the existing caller gate and the explicit scheduled-admin authorization may invoke it.
CREATE OR REPLACE FUNCTION private.bi_execute_query_v2(p_scope text,p_from timestamptz,p_to timestamptz,p_query jsonb,p_warehouse_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE dataset text; meta jsonb; metrics text[]; output_metrics text[]; groups text[]; requested_groups text[]; required text[]:='{}'; filters jsonb; thresholds jsonb; calculations jsonb; definition jsonb; left_def jsonb; right_def jsonb; calc_id text; compare boolean:=false; order_field text; direction text; row_limit int; row_offset int; x jsonb; m text; k text; output jsonb; total_groups bigint; before_from timestamptz; before_to timestamptz;
BEGIN
 PERFORM private.bi_check_period_v1(p_from,p_to);
 IF p_query IS NULL OR jsonb_typeof(p_query)<>'object' OR octet_length(p_query::text)>12000 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_query) t WHERE t NOT IN ('dataset','metrics','group_by','filters','having','calculate','compare','sort','direction','limit','offset')) THEN RAISE EXCEPTION 'invalid BI query object'; END IF;
 dataset:=p_query->>'dataset'; meta:=private.bi_catalog_v1()->dataset;
 IF meta IS NULL OR NOT coalesce((meta->'scopes')?p_scope,false) THEN RAISE EXCEPTION 'dataset outside specialist scope'; END IF;
 IF (meta->>'warehouse')::boolean AND NOT EXISTS(SELECT 1 FROM public.warehouses WHERE id=p_warehouse_id AND is_active AND NOT is_quarantine) THEN RAISE EXCEPTION 'active warehouse scope required'; END IF;
 IF jsonb_typeof(p_query->'metrics') IS DISTINCT FROM 'array' OR jsonb_array_length(p_query->'metrics') NOT BETWEEN 1 AND 4 THEN RAISE EXCEPTION 'select one to four metrics'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_query->'metrics') a WHERE jsonb_typeof(a)<>'string' OR NOT (meta->'metrics') ? (a#>>'{}')) THEN RAISE EXCEPTION 'unknown metric for dataset'; END IF;
 SELECT array_agg(v ORDER BY ord) INTO metrics FROM jsonb_array_elements_text(p_query->'metrics') WITH ORDINALITY a(v,ord);
 IF cardinality(metrics)<>(SELECT count(DISTINCT v) FROM unnest(metrics) v) THEN RAISE EXCEPTION 'duplicate metric'; END IF;
 IF jsonb_typeof(coalesce(p_query->'group_by','[]'))<>'array' OR jsonb_array_length(coalesce(p_query->'group_by','[]'))>4 THEN RAISE EXCEPTION 'invalid grouping'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(p_query->'group_by','[]')) a WHERE jsonb_typeof(a)<>'string' OR NOT (meta->'dimensions') ? (a#>>'{}')) THEN RAISE EXCEPTION 'unknown grouping field'; END IF;
 SELECT coalesce(array_agg(v ORDER BY ord),'{}') INTO groups FROM jsonb_array_elements_text(coalesce(p_query->'group_by','[]')) WITH ORDINALITY a(v,ord);
 IF cardinality(groups)<>(SELECT count(DISTINCT v) FROM unnest(groups) v) THEN RAISE EXCEPTION 'duplicate grouping field'; END IF;
 requested_groups:=groups;
 FOREACH m IN ARRAY metrics LOOP
   FOR k IN SELECT jsonb_array_elements_text(meta->'metrics'->m->'requires') LOOP
     IF NOT k=ANY(required) THEN required:=array_append(required,k); END IF;
     IF NOT k=ANY(groups) THEN groups:=array_append(groups,k); END IF;
   END LOOP;
 END LOOP;
 IF cardinality(groups)>4 THEN RAISE EXCEPTION 'reduce grouping fields to allow currency, item and unit separation'; END IF;
 output_metrics:=metrics; calculations:=coalesce(p_query->'calculate','[]');
 IF jsonb_typeof(calculations)<>'array' OR jsonb_array_length(calculations)>2 THEN RAISE EXCEPTION 'at most two calculated measures'; END IF;
 FOR x IN SELECT value FROM jsonb_array_elements(calculations) LOOP
   calc_id:=x->>'id';
   IF jsonb_typeof(x)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(x) t WHERE t NOT IN ('id','op','left','right')) OR NOT coalesce(calc_id IN ('calc_1','calc_2'),false) OR calc_id=ANY(output_metrics) OR NOT coalesce((x->>'left')=ANY(metrics) AND (x->>'right')=ANY(metrics),false) OR NOT coalesce(x->>'op' IN ('sum','difference','ratio','ratio_pct'),false) THEN RAISE EXCEPTION 'invalid calculated measure'; END IF;
   left_def:=meta->'metrics'->(x->>'left'); right_def:=meta->'metrics'->(x->>'right');
   IF x->>'op' IN ('sum','difference','ratio_pct') AND left_def->>'unit' IS DISTINCT FROM right_def->>'unit' THEN RAISE EXCEPTION 'calculation requires matching units'; END IF;
   definition:=jsonb_build_object('label',(left_def->>'label')||CASE x->>'op' WHEN 'sum' THEN ' + ' WHEN 'difference' THEN ' minus ' WHEN 'ratio_pct' THEN ' as % of ' ELSE ' divided by ' END||(right_def->>'label'),'unit',CASE x->>'op' WHEN 'ratio_pct' THEN '%' WHEN 'ratio' THEN (left_def->>'unit')||' / '||(right_def->>'unit') ELSE left_def->>'unit' END,'reduce','calculated','formula',x,'requires',(SELECT coalesce(jsonb_agg(DISTINCT v),'[]') FROM jsonb_array_elements((left_def->'requires')||(right_def->'requires')) v));
   meta:=jsonb_set(meta,ARRAY['metrics',calc_id],definition,true); output_metrics:=array_append(output_metrics,calc_id);
 END LOOP;
 filters:=coalesce(p_query->'filters','[]'); thresholds:=coalesce(p_query->'having','[]');
 IF jsonb_typeof(filters)<>'array' OR jsonb_array_length(filters)>6 OR jsonb_typeof(thresholds)<>'array' OR jsonb_array_length(thresholds)>4 THEN RAISE EXCEPTION 'invalid filters'; END IF;
 FOR x IN SELECT value FROM jsonb_array_elements(filters) LOOP
   IF jsonb_typeof(x)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(x) t WHERE t NOT IN ('field','op','value')) OR NOT coalesce((meta->'dimensions') ? (x->>'field'),false) OR NOT coalesce(x->>'op' IN ('eq','neq','contains'),false) OR jsonb_typeof(x->'value') IS DISTINCT FROM 'string' OR length(btrim(x->>'value')) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'invalid dimension filter'; END IF;
 END LOOP;
 FOR x IN SELECT value FROM jsonb_array_elements(thresholds) LOOP
   IF jsonb_typeof(x)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(x) t WHERE t NOT IN ('metric','op','value')) OR NOT coalesce((x->>'metric')=ANY(output_metrics),false) OR NOT coalesce(x->>'op' IN ('eq','gt','gte','lt','lte'),false) OR jsonb_typeof(x->'value') IS DISTINCT FROM 'number' OR abs((x->>'value')::numeric)>1000000000000000 THEN RAISE EXCEPTION 'invalid aggregate filter'; END IF;
 END LOOP;
 IF p_query ? 'compare' AND jsonb_typeof(p_query->'compare')<>'boolean' THEN RAISE EXCEPTION 'invalid comparison'; END IF;
 compare:=coalesce((p_query->>'compare')::boolean,false);
 IF compare AND groups && ARRAY['day','week','month']::text[] THEN RAISE EXCEPTION 'use date grouping for trends or non-date groups for preceding-period comparison'; END IF;
 IF dataset='profit_loss' AND ((p_from AT TIME ZONE 'Africa/Harare')::time<>time '00:00' OR (p_to AT TIME ZONE 'Africa/Harare')::time<>time '00:00') THEN RAISE EXCEPTION 'accounting queries require whole Harare calendar days'; END IF;
 IF compare AND (meta->>'snapshot')::boolean THEN RAISE EXCEPTION 'current snapshots cannot be compared to historical periods'; END IF;
 before_to:=p_from; before_from:=p_from-(p_to-p_from);
 order_field:=coalesce(p_query->>'sort',metrics[1]);direction:=coalesce(p_query->>'direction','desc');
 IF NOT (order_field='group' OR order_field=ANY(output_metrics)) OR direction NOT IN ('asc','desc') THEN RAISE EXCEPTION 'invalid ranking'; END IF;
 IF (p_query ? 'limit' AND (jsonb_typeof(p_query->'limit')<>'number' OR (p_query->>'limit') !~ '^[0-9]+$')) OR (p_query ? 'offset' AND (jsonb_typeof(p_query->'offset')<>'number' OR (p_query->>'offset') !~ '^[0-9]+$')) THEN RAISE EXCEPTION 'invalid pagination'; END IF;
 row_limit:=coalesce((p_query->>'limit')::int,25);row_offset:=coalesce((p_query->>'offset')::int,0);
 IF row_limit NOT BETWEEN 1 AND 100 OR row_offset NOT BETWEEN 0 AND 10000 THEN RAISE EXCEPTION 'BI page outside supported bounds'; END IF;
 -- Full outer comparison retains groups seen only in the previous period. No zero is invented for missing records.
 WITH current_cube AS MATERIALIZED (SELECT * FROM private.bi_cube_v1(dataset,meta,p_from,p_to,p_warehouse_id,metrics,groups,filters)),
 previous_cube AS MATERIALIZED (SELECT * FROM private.bi_cube_v1(dataset,meta,before_from,before_to,p_warehouse_id,metrics,groups,filters) WHERE compare),
 joined AS (
 SELECT coalesce(c.group_key,p.group_key) AS g,private.bi_calculate_v1(c.vals,calculations) AS v,private.bi_calculate_v1(p.vals,calculations) AS prev,c.observations AS obs,p.observations AS prev_obs,coalesce(c.source_rows,0) AS n,coalesce(p.source_rows,0) AS prev_n
 FROM current_cube c FULL JOIN previous_cube p ON p.group_key=c.group_key
 ), matched AS MATERIALIZED (
 SELECT * FROM joined j WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(thresholds) f WHERE NOT coalesce(CASE f->>'op'
 WHEN 'eq' THEN (j.v->>(f->>'metric'))::numeric=(f->>'value')::numeric
 WHEN 'gt' THEN (j.v->>(f->>'metric'))::numeric>(f->>'value')::numeric
 WHEN 'gte' THEN (j.v->>(f->>'metric'))::numeric>=(f->>'value')::numeric
 WHEN 'lt' THEN (j.v->>(f->>'metric'))::numeric<(f->>'value')::numeric
 WHEN 'lte' THEN (j.v->>(f->>'metric'))::numeric<=(f->>'value')::numeric END,false))
 ), ordered AS (
 SELECT j.*,row_number() OVER (ORDER BY
 CASE WHEN order_field<>'group' THEN ARRAY(SELECT j.g->>r FROM jsonb_array_elements_text(meta->'metrics'->order_field->'requires') r) END,
 CASE WHEN order_field<>'group' AND direction='asc' THEN (j.v->>order_field)::numeric END ASC NULLS LAST,
 CASE WHEN order_field<>'group' AND direction='desc' THEN (j.v->>order_field)::numeric END DESC NULLS LAST,
 CASE WHEN order_field='group' AND direction='desc' THEN ARRAY(SELECT j.g->>r FROM unnest(groups) r) END DESC,
 ARRAY(SELECT j.g->>r FROM unnest(groups) r),j.g::text) AS rn FROM matched j
 ), page AS (SELECT * FROM ordered ORDER BY rn LIMIT row_limit OFFSET row_offset)
 SELECT (SELECT count(*) FROM matched),coalesce(jsonb_agg(jsonb_build_object('group',g,'values',v,'observations',obs,'source_rows',n,'previous_values',prev,'previous_observations',prev_obs,'previous_source_rows',prev_n) ORDER BY rn),'[]') INTO total_groups,output FROM page;
 RETURN jsonb_build_object('version','bi-v1','dataset',dataset,'label',meta->'label','source',meta->'source','note',meta->'note','snapshot',(meta->>'snapshot')::boolean,'as_of',now(),'from',p_from,'to',p_to,'previous_from',CASE WHEN compare THEN before_from END,'previous_to',CASE WHEN compare THEN before_to END,'metrics',output_metrics,'base_metrics',metrics,'calculate',calculations,'metric_definitions',(SELECT jsonb_object_agg(m2,meta->'metrics'->m2) FROM unnest(output_metrics) m2),'group_by',groups,'requested_group_by',requested_groups,'required_group_by',required,'filters',filters,'having',thresholds,'sort',order_field,'direction',direction,'limit',row_limit,'offset',row_offset,'total_groups',total_groups,'rows',output,'comparison',compare,'warehouse_scoped',(meta->>'warehouse')::boolean,'ranking_note','Metric sorting is within comparable currency, item or unit groups when required. Missing observations are not zero. Counts are at the dataset grain.');
END $$;
REVOKE ALL ON FUNCTION private.bi_execute_query_v2(text,timestamptz,timestamptz,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.query_staff_bi(p_scope text,p_from timestamptz,p_to timestamptz,p_query jsonb,p_warehouse_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT coalesce(public.is_staff(),false) THEN RAISE EXCEPTION 'staff session required'; END IF;
 PERFORM private.bi_gate_v1(p_scope,private.bi_catalog_v1()->(p_query->>'dataset'),p_from,p_to,p_warehouse_id);
 RETURN private.bi_execute_query_v2(p_scope,p_from,p_to,p_query,p_warehouse_id);
END $$;
REVOKE ALL ON FUNCTION public.query_staff_bi(text,timestamptz,timestamptz,jsonb,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.query_staff_bi(text,timestamptz,timestamptz,jsonb,uuid) TO authenticated;
-- Admin-owned schedules: explicit authorization on creation, current owner role rechecked on every unattended run.
CREATE TABLE private.bi_monitor_rules (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 100),scope text NOT NULL,warehouse_id uuid,
 query jsonb NOT NULL CHECK(jsonb_typeof(query)='object' AND octet_length(query::text)<=12000),
 cadence text NOT NULL CHECK(cadence IN ('daily','weekly','monthly')),lookback_days integer NOT NULL CHECK(lookback_days BETWEEN 1 AND 366),
 change_metric text,change_pct numeric CHECK(change_pct>0 AND change_pct<=10000),
 enabled boolean NOT NULL DEFAULT true,next_run timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((change_metric IS NULL)=(change_pct IS NULL))
);
CREATE TABLE private.bi_monitor_runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),rule_id uuid NOT NULL REFERENCES private.bi_monitor_rules(id) ON DELETE CASCADE,
 scheduled_for timestamptz NOT NULL,ran_at timestamptz NOT NULL DEFAULT now(),status text NOT NULL CHECK(status IN ('report','attention','clear','incomplete','failed')),
 result jsonb,alerts jsonb NOT NULL DEFAULT '[]',UNIQUE(rule_id,scheduled_for)
);
ALTER TABLE private.bi_monitor_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.bi_monitor_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.bi_monitor_rules,private.bi_monitor_runs FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX bi_monitor_due_idx ON private.bi_monitor_rules(next_run) WHERE enabled;
CREATE INDEX bi_monitor_runs_latest_idx ON private.bi_monitor_runs(rule_id,ran_at DESC);
CREATE FUNCTION private.bi_monitor_next(p_cadence text,p_now timestamptz) RETURNS timestamptz LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 WITH c AS (SELECT CASE p_cadence WHEN 'daily' THEN date_trunc('day',p_now AT TIME ZONE 'Africa/Harare') WHEN 'weekly' THEN date_trunc('week',p_now AT TIME ZONE 'Africa/Harare') WHEN 'monthly' THEN date_trunc('month',p_now AT TIME ZONE 'Africa/Harare') END+interval '6 hours' AS slot)
 SELECT (CASE WHEN slot>p_now AT TIME ZONE 'Africa/Harare' THEN slot ELSE slot+CASE p_cadence WHEN 'daily' THEN interval '1 day' WHEN 'weekly' THEN interval '7 days' WHEN 'monthly' THEN interval '1 month' END END) AT TIME ZONE 'Africa/Harare' FROM c
$$;
REVOKE ALL ON FUNCTION private.bi_monitor_next(text,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION private.bi_monitor_owner_allowed(p_owner uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.profiles p JOIN public.staff_roles s ON s.user_id=p.id WHERE p.id=p_owner AND p.is_staff AND NOT p.must_change_password AND s.role::text='admin')
$$;
REVOKE ALL ON FUNCTION private.bi_monitor_owner_allowed(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.create_staff_bi_monitor(p_saved_id uuid,p_cadence text,p_days integer,p_change_metric text DEFAULT NULL,p_change_pct numeric DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e jsonb;q jsonb;v jsonb;id uuid;f timestamptz;t timestamptz;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_staff() OR NOT private.bi_monitor_owner_allowed(auth.uid()) THEN RAISE EXCEPTION 'active administrator required'; END IF;
 IF p_cadence IS NULL OR p_cadence NOT IN ('daily','weekly','monthly') OR p_days IS NULL OR p_days NOT BETWEEN 1 AND 366 OR (p_change_metric IS NULL)<>(p_change_pct IS NULL) OR (p_change_pct IS NOT NULL AND NOT (p_change_pct>0 AND p_change_pct<=10000)) THEN RAISE EXCEPTION 'invalid monitor schedule'; END IF;
 e:=public.get_staff_bi_workspace(p_saved_id);IF e->>'kind'<>'query' THEN RAISE EXCEPTION 'saved query required'; END IF;
 q:=e#>'{payload,query}'; q:=q||'{"limit":100,"offset":0}'::jsonb;
 t:=date_trunc('day',now() AT TIME ZONE 'Africa/Harare') AT TIME ZONE 'Africa/Harare';f:=t-make_interval(days=>p_days);
 v:=public.query_staff_bi(e->>'scope',f,t,q,(e->>'warehouse_id')::uuid);
 IF p_change_metric IS NOT NULL AND (NOT (v->'metrics')?p_change_metric OR NOT coalesce((v->>'comparison')::boolean,false) OR jsonb_array_length(coalesce(v->'having','[]'))>0) THEN RAISE EXCEPTION 'change monitoring requires a selected metric, period comparison and no aggregate filters'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('bi-monitor:'||auth.uid()::text,0));
 IF (SELECT count(*) FROM private.bi_monitor_rules WHERE owner_id=auth.uid())>=20 THEN RAISE EXCEPTION 'monitor limit reached'; END IF;
 INSERT INTO private.bi_monitor_rules(owner_id,title,scope,warehouse_id,query,cadence,lookback_days,change_metric,change_pct,next_run) VALUES(auth.uid(),e->>'title',e->>'scope',(e->>'warehouse_id')::uuid,q,p_cadence,p_days,p_change_metric,p_change_pct,private.bi_monitor_next(p_cadence,now())) RETURNING bi_monitor_rules.id INTO id;RETURN id;
END $$;
CREATE FUNCTION public.list_staff_bi_monitors(p_scope text,p_warehouse_id uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_staff() OR NOT private.bi_monitor_owner_allowed(auth.uid()) THEN RAISE EXCEPTION 'active administrator required'; END IF;
 PERFORM private.bi_workspace_access(p_scope,now()-interval '1 day',now(),p_warehouse_id);
 RETURN (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.created_at DESC),'[]') FROM (SELECT r.id,r.title,r.cadence,r.lookback_days,r.change_metric,r.change_pct,r.enabled,r.next_run,r.created_at,(SELECT jsonb_build_object('id',a.id,'status',a.status,'ran_at',a.ran_at,'alerts',a.alerts) FROM private.bi_monitor_runs a WHERE a.rule_id=r.id ORDER BY a.ran_at DESC LIMIT 1) AS latest FROM private.bi_monitor_rules r WHERE r.owner_id=auth.uid() AND r.scope=p_scope AND r.warehouse_id IS NOT DISTINCT FROM p_warehouse_id)x);
END $$;
CREATE FUNCTION public.get_staff_bi_monitor_run(p_run_id uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE r private.bi_monitor_rules%ROWTYPE; a private.bi_monitor_runs%ROWTYPE;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_staff() OR NOT private.bi_monitor_owner_allowed(auth.uid()) THEN RAISE EXCEPTION 'active administrator required'; END IF;
 SELECT a0.* INTO a FROM private.bi_monitor_runs a0 JOIN private.bi_monitor_rules r0 ON r0.id=a0.rule_id WHERE a0.id=p_run_id AND r0.owner_id=auth.uid();IF NOT FOUND THEN RAISE EXCEPTION 'monitor run unavailable';END IF;
 SELECT * INTO r FROM private.bi_monitor_rules WHERE id=a.rule_id;
 PERFORM private.bi_workspace_access(r.scope,coalesce((a.result->>'from')::timestamptz,now()-interval '1 day'),coalesce((a.result->>'to')::timestamptz,now()),r.warehouse_id);
 RETURN to_jsonb(a)-'rule_id';
END $$;
CREATE FUNCTION public.set_staff_bi_monitor_enabled(p_id uuid,p_enabled boolean) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
 IF auth.uid() IS NULL OR NOT public.is_staff() OR NOT private.bi_monitor_owner_allowed(auth.uid()) OR p_enabled IS NULL THEN RAISE EXCEPTION 'active administrator required'; END IF;
 UPDATE private.bi_monitor_rules SET enabled=p_enabled,next_run=private.bi_monitor_next(cadence,now()) WHERE id=p_id AND owner_id=auth.uid(); RETURN FOUND;
END $$;
CREATE FUNCTION public.delete_staff_bi_monitor(p_id uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'session required'; END IF; DELETE FROM private.bi_monitor_rules WHERE id=p_id AND owner_id=auth.uid(); RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.create_staff_bi_monitor(uuid,text,integer,text,numeric),public.list_staff_bi_monitors(text,uuid),public.get_staff_bi_monitor_run(uuid),public.set_staff_bi_monitor_enabled(uuid,boolean),public.delete_staff_bi_monitor(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.create_staff_bi_monitor(uuid,text,integer,text,numeric),public.list_staff_bi_monitors(text,uuid),public.get_staff_bi_monitor_run(uuid),public.set_staff_bi_monitor_enabled(uuid,boolean),public.delete_staff_bi_monitor(uuid) TO authenticated;

CREATE FUNCTION private.sweep_bi_monitors(p_now timestamptz DEFAULT now()) RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r private.bi_monitor_rules%ROWTYPE;v jsonb;alerts jsonb;state text;f timestamptz;t timestamptz;done int:=0;failed int:=0;paused int:=0;matched int:=0;insufficient int;row_count int;
BEGIN
 -- Host timer executes the fixed private function. No public or service-role grant, no JWT impersonation.
 FOR r IN SELECT * FROM private.bi_monitor_rules WHERE enabled AND next_run<=p_now ORDER BY next_run,id FOR UPDATE SKIP LOCKED LIMIT 10 LOOP
  IF NOT private.bi_monitor_owner_allowed(r.owner_id) THEN UPDATE private.bi_monitor_rules SET enabled=false WHERE id=r.id;paused:=paused+1;CONTINUE;END IF;
  t:=date_trunc('day',p_now AT TIME ZONE 'Africa/Harare') AT TIME ZONE 'Africa/Harare';f:=t-make_interval(days=>r.lookback_days);alerts:='[]';state:='report';
  BEGIN
   v:=private.bi_execute_query_v2(r.scope,f,t,r.query,r.warehouse_id);row_count:=(v->>'total_groups')::int;
   IF r.change_metric IS NOT NULL THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('group',x->'group','metric',r.change_metric,'current',x->'values'->r.change_metric,'previous',x->'previous_values'->r.change_metric,'change_pct',round(100*((x->'values'->>r.change_metric)::numeric-(x->'previous_values'->>r.change_metric)::numeric)/nullif((x->'previous_values'->>r.change_metric)::numeric,0),2),'action','Review the underlying transactions and operational causes before acting.')) FILTER(WHERE (x->'previous_values'->>r.change_metric)::numeric>0 AND abs(100*((x->'values'->>r.change_metric)::numeric-(x->'previous_values'->>r.change_metric)::numeric)/nullif((x->'previous_values'->>r.change_metric)::numeric,0))>=r.change_pct),'[]'),count(*) FILTER(WHERE (x->'previous_values'->>r.change_metric) IS NULL OR (x->'values'->>r.change_metric) IS NULL OR (x->'previous_values'->>r.change_metric)::numeric<=0) INTO alerts,insufficient FROM jsonb_array_elements(v->'rows') x;
    state:=CASE WHEN jsonb_array_length(alerts)>0 THEN 'attention' WHEN row_count>100 OR row_count=0 OR insufficient>0 THEN 'incomplete' ELSE 'clear' END;
   ELSIF jsonb_array_length(coalesce(v->'having','[]'))>0 THEN
    state:=CASE WHEN row_count>0 THEN 'attention' ELSE 'incomplete' END;
    IF row_count>0 THEN alerts:=jsonb_build_array(jsonb_build_object('matched_groups',row_count,'action','Review the groups matching your saved thresholds.')); END IF;
   END IF;
   IF row_count=0 AND state='report' THEN state:='incomplete';END IF;
   IF state='attention' THEN matched:=matched+1;END IF;
   INSERT INTO private.bi_monitor_runs(rule_id,scheduled_for,status,result,alerts) VALUES(r.id,r.next_run,state,v,alerts) ON CONFLICT(rule_id,scheduled_for) DO NOTHING;
   done:=done+1;
  EXCEPTION WHEN OTHERS THEN
   INSERT INTO private.bi_monitor_runs(rule_id,scheduled_for,status,alerts) VALUES(r.id,r.next_run,'failed','[{"action":"Recheck the saved dataset, access and filters."}]') ON CONFLICT(rule_id,scheduled_for) DO NOTHING;failed:=failed+1;
  END;
  UPDATE private.bi_monitor_rules SET next_run=private.bi_monitor_next(r.cadence,p_now) WHERE id=r.id;
  DELETE FROM private.bi_monitor_runs WHERE rule_id=r.id AND id IN (SELECT id FROM private.bi_monitor_runs WHERE rule_id=r.id ORDER BY ran_at DESC,id DESC OFFSET 30);
 END LOOP;
 RETURN jsonb_build_object('completed',done,'attention',matched,'failed',failed,'paused',paused);
END $$;
REVOKE ALL ON FUNCTION private.sweep_bi_monitors(timestamptz) FROM PUBLIC,anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';
