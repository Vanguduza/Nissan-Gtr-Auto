-- The catalogue is the entire query vocabulary. Values never become SQL code.
CREATE OR REPLACE FUNCTION private.bi_check_period_v1(p_from timestamptz,p_to timestamptz) RETURNS void
LANGUAGE plpgsql STABLE SET search_path='' AS $$ BEGIN
 IF p_from IS NULL OR p_to IS NULL OR NOT isfinite(p_from) OR NOT isfinite(p_to) OR p_to<=p_from OR p_to-p_from>interval '366 days' THEN RAISE EXCEPTION 'BI requires a valid period of at most 366 days'; END IF;
END $$;
REVOKE ALL ON FUNCTION private.bi_check_period_v1(timestamptz,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION private.bi_gate_v1(p_scope text,p_dataset jsonb,p_from timestamptz,p_to timestamptz,p_warehouse uuid) RETURNS void
LANGUAGE plpgsql STABLE SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT coalesce(public.is_staff(),false) THEN RAISE EXCEPTION 'staff session required'; END IF;
 PERFORM private.bi_check_period_v1(p_from,p_to);
 IF p_scope IS NULL OR p_dataset IS NULL OR NOT coalesce((p_dataset->'scopes') ? p_scope,false) THEN RAISE EXCEPTION 'dataset outside specialist scope'; END IF;
 IF p_scope='business' THEN PERFORM public.get_staff_ai_skill_data('business',p_from,p_to); END IF;
 IF p_dataset->>'gate'='warehouse' THEN
   PERFORM public._assert_ai_stores_staff();
   IF NOT coalesce(private.staff_module_allowed('warehouse'),false) OR NOT EXISTS(SELECT 1 FROM public.warehouses w WHERE w.id=p_warehouse AND w.is_active AND NOT w.is_quarantine) THEN RAISE EXCEPTION 'active warehouse scope required'; END IF;
 ELSE
   PERFORM public.get_staff_ai_skill_data(p_dataset->>'gate',p_from,p_to);
 END IF;
END $$;
REVOKE ALL ON FUNCTION private.bi_gate_v1(text,jsonb,timestamptz,timestamptz,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.get_staff_bi_catalog(p_scope text,p_from timestamptz,p_to timestamptz,p_warehouse_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE item record; result jsonb:='{}'; denied text[]:='{}'; allowed text[]:='{}'; gate_key text;
BEGIN
 IF auth.uid() IS NULL OR NOT coalesce(public.is_staff(),false) THEN RAISE EXCEPTION 'staff session required'; END IF;
 PERFORM private.bi_check_period_v1(p_from,p_to);
 IF p_scope NOT IN ('business','finance','marketing','sales','items','stock','warehouse','procurement','logistics','hr','fleet','operations') OR p_scope IS NULL THEN RAISE EXCEPTION 'unknown BI scope'; END IF;
 FOR item IN SELECT key,value FROM jsonb_each(private.bi_catalog_v1()) WHERE (value->'scopes') ? p_scope LOOP
   gate_key:=item.value->>'gate';
   IF NOT gate_key=ANY(allowed) AND NOT gate_key=ANY(denied) THEN
     BEGIN PERFORM private.bi_gate_v1(p_scope,item.value,p_from,p_to,p_warehouse_id); allowed:=array_append(allowed,gate_key);
     EXCEPTION WHEN OTHERS THEN denied:=array_append(denied,gate_key); END;
   END IF;
   IF gate_key=ANY(allowed) THEN result:=result||jsonb_build_object(item.key,item.value-'gate'-'scopes'); END IF;
 END LOOP;
 RETURN jsonb_build_object('version','bi-v1','datasets',result,'max_days',366,'max_metrics',4,'max_dimensions',4,'max_rows',100,'max_filters',6);
END $$;
REVOKE ALL ON FUNCTION public.get_staff_bi_catalog(text,timestamptz,timestamptz,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_staff_bi_catalog(text,timestamptz,timestamptz,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION private.bi_cube_v1(p_dataset text,p_meta jsonb,p_from timestamptz,p_to timestamptz,p_warehouse uuid,p_metrics text[],p_groups text[],p_filters jsonb)
RETURNS TABLE(group_key jsonb,vals jsonb,observations jsonb,source_rows bigint)
LANGUAGE sql STABLE SET search_path='' AS $$
WITH filtered AS MATERIALIZED (
 SELECT coalesce((SELECT jsonb_object_agg(k,coalesce(r.dims->k,'null'::jsonb)) FROM unnest(p_groups) k),'{}'::jsonb) g,r.measures
 FROM private.bi_rows_v1(p_dataset,p_from,p_to,p_warehouse) r
 WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_filters) f WHERE NOT coalesce(CASE f->>'op'
  WHEN 'eq' THEN lower(r.dims->>(f->>'field'))=lower(f->>'value')
  WHEN 'neq' THEN lower(r.dims->>(f->>'field'))<>lower(f->>'value')
  WHEN 'contains' THEN strpos(lower(r.dims->>(f->>'field')),lower(f->>'value'))>0
 END,false))
), measures AS (
 SELECT f.g,m AS metric,count(*) AS n,count(f.measures->>m) AS observed,
 CASE p_meta->'metrics'->m->>'reduce'
 WHEN 'sum' THEN sum((f.measures->>m)::numeric)
 WHEN 'avg' THEN avg((f.measures->>m)::numeric)
 WHEN 'min' THEN min((f.measures->>m)::numeric)
 WHEN 'max' THEN max((f.measures->>m)::numeric)
 END AS v FROM filtered f CROSS JOIN unnest(p_metrics) m GROUP BY f.g,m
)
SELECT g,jsonb_object_agg(metric,round(v,6)),jsonb_object_agg(metric,observed),max(n) FROM measures GROUP BY g;
$$;
REVOKE ALL ON FUNCTION private.bi_cube_v1(text,jsonb,timestamptz,timestamptz,uuid,text[],text[],jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Calculations are explicit arithmetic on aggregated values, not model-generated numbers.
CREATE OR REPLACE FUNCTION private.bi_calculate_v1(p_values jsonb,p_calculations jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE c jsonb; a numeric; b numeric; v numeric; result jsonb:=p_values;
BEGIN
 IF p_values IS NULL THEN RETURN NULL; END IF;
 FOR c IN SELECT value FROM jsonb_array_elements(p_calculations) LOOP
   a:=(p_values->>(c->>'left'))::numeric; b:=(p_values->>(c->>'right'))::numeric;
   v:=CASE c->>'op' WHEN 'sum' THEN a+b WHEN 'difference' THEN a-b WHEN 'ratio' THEN a/nullif(b,0) WHEN 'ratio_pct' THEN 100*a/nullif(b,0) END;
   result:=result||jsonb_build_object(c->>'id',round(v,6));
 END LOOP;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION private.bi_calculate_v1(jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.query_staff_bi(p_scope text,p_from timestamptz,p_to timestamptz,p_query jsonb,p_warehouse_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE dataset text; meta jsonb; metrics text[]; output_metrics text[]; groups text[]; requested_groups text[]; required text[]:='{}'; filters jsonb; thresholds jsonb; calculations jsonb; definition jsonb; left_def jsonb; right_def jsonb; calc_id text; compare boolean:=false; order_field text; direction text; row_limit int; row_offset int; x jsonb; m text; k text; output jsonb; total_groups bigint; before_from timestamptz; before_to timestamptz;
BEGIN
 IF auth.uid() IS NULL OR NOT coalesce(public.is_staff(),false) THEN RAISE EXCEPTION 'staff session required'; END IF;
 PERFORM private.bi_check_period_v1(p_from,p_to);
 IF p_query IS NULL OR jsonb_typeof(p_query)<>'object' OR octet_length(p_query::text)>12000 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_query) t WHERE t NOT IN ('dataset','metrics','group_by','filters','having','calculate','compare','sort','direction','limit','offset')) THEN RAISE EXCEPTION 'invalid BI query object'; END IF;
 dataset:=p_query->>'dataset'; meta:=private.bi_catalog_v1()->dataset;
 PERFORM private.bi_gate_v1(p_scope,meta,p_from,p_to,p_warehouse_id);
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
REVOKE ALL ON FUNCTION public.query_staff_bi(text,timestamptz,timestamptz,jsonb,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.query_staff_bi(text,timestamptz,timestamptz,jsonb,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';

-- Compare already aggregated datasets, never raw records. Both legs independently pass their scope gates.
CREATE OR REPLACE FUNCTION public.compare_staff_bi(p_scope text,p_from timestamptz,p_to timestamptz,p_left jsonb,p_right jsonb,p_left_metric text,p_right_metric text,p_operation text DEFAULT 'side_by_side',p_warehouse_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE l jsonb; r jsonb; ld jsonb; rd jsonb; group_fields jsonb; required jsonb; unit text; calc jsonb; defs jsonb; metrics text[]; result jsonb; n bigint; mixed boolean; label text; formula_note text:='';
BEGIN
 IF auth.uid() IS NULL OR NOT coalesce(public.is_staff(),false) THEN RAISE EXCEPTION 'staff session required'; END IF;
 PERFORM private.bi_check_period_v1(p_from,p_to);
 IF p_operation IS NULL OR p_operation NOT IN ('side_by_side','sum','difference','ratio','ratio_pct','coverage_days') OR p_left_metric IS NULL OR p_right_metric IS NULL OR jsonb_typeof(p_left) IS DISTINCT FROM 'object' OR jsonb_typeof(p_right) IS DISTINCT FROM 'object' OR coalesce((p_left->>'compare')::boolean,false) OR coalesce((p_right->>'compare')::boolean,false) THEN RAISE EXCEPTION 'invalid aligned comparison'; END IF;
 l:=public.query_staff_bi(p_scope,p_from,p_to,p_left||'{"limit":100,"offset":0}'::jsonb,p_warehouse_id);
 r:=public.query_staff_bi(p_scope,p_from,p_to,p_right||'{"limit":100,"offset":0}'::jsonb,p_warehouse_id);
 IF (l->>'total_groups')::bigint>100 OR (r->>'total_groups')::bigint>100 THEN RAISE EXCEPTION 'aligned comparison requires at most 100 groups per dataset; narrow filters first'; END IF;
 IF NOT (l->'metrics')?p_left_metric OR NOT (r->'metrics')?p_right_metric THEN RAISE EXCEPTION 'comparison measure must be selected'; END IF;
 IF NOT ((l->'group_by') @> (r->'group_by') AND (r->'group_by') @> (l->'group_by')) THEN RAISE EXCEPTION 'aligned comparisons require the same grouping fields, including required currency and unit fields'; END IF;
 -- The query may filter each leg differently; show both filters explicitly in the evidence.
 group_fields:=l->'group_by';ld:=l->'metric_definitions'->p_left_metric;rd:=r->'metric_definitions'->p_right_metric;
 required:=(SELECT coalesce(jsonb_agg(DISTINCT v),'[]') FROM jsonb_array_elements((ld->'requires')||(rd->'requires')) v);
 mixed:=(l->>'snapshot')::boolean IS DISTINCT FROM (r->>'snapshot')::boolean;
 IF p_operation IN ('sum','difference','ratio_pct') AND ld->>'unit' IS DISTINCT FROM rd->>'unit' THEN RAISE EXCEPTION 'comparison arithmetic requires compatible units'; END IF;
 IF p_operation='coverage_days' AND NOT (l->>'dataset' IN ('stock_catalogue','warehouse_stock') AND r->>'dataset' IN ('item_sales','warehouse_demand') AND p_left_metric IN ('saleable_units','units') AND p_right_metric='units' AND group_fields?'oem' AND group_fields?'uom' AND (l->>'snapshot')::boolean AND NOT (r->>'snapshot')::boolean) THEN RAISE EXCEPTION 'stock cover requires matching item and unit groups, current stock and recorded physical demand'; END IF;
 label:=(l->>'label')||' compared with '||(r->>'label');
 defs:=jsonb_build_object('left_value',ld||jsonb_build_object('label',(l->>'label')||': '||(ld->>'label')),'right_value',rd||jsonb_build_object('label',(r->>'label')||': '||(rd->>'label')));metrics:=ARRAY['left_value','right_value'];
 IF p_operation<>'side_by_side' THEN
  unit:=CASE p_operation WHEN 'ratio_pct' THEN '%' WHEN 'ratio' THEN (ld->>'unit')||' / '||(rd->>'unit') WHEN 'coverage_days' THEN 'days' ELSE ld->>'unit' END;
  calc:=jsonb_build_object('label',CASE p_operation WHEN 'coverage_days' THEN 'Observed sales-rate stock cover (days)' ELSE 'Left '||CASE p_operation WHEN 'sum' THEN 'plus' WHEN 'difference' THEN 'minus' WHEN 'ratio_pct' THEN 'as % of' ELSE 'divided by' END||' right' END,'unit',unit,'requires',required,'reduce','calculated');
  defs:=defs||jsonb_build_object('calculation',calc);metrics:=array_append(metrics,'calculation');
  formula_note:=CASE WHEN p_operation='coverage_days' THEN ' Stock cover = current units / recorded gross units sold × selected period days. This is a descriptive estimate, not a demand forecast; no sales or missing data produces unavailable cover.' ELSE ' The calculation is explicit arithmetic on the two measures; it does not prove causation, profitability or reconciliation.' END;
 END IF;
 WITH left_rows AS (SELECT x->'group' AS g,(x->'values'->>p_left_metric)::numeric AS v,(x->>'source_rows')::bigint AS n FROM jsonb_array_elements(l->'rows') x),
 right_rows AS (SELECT x->'group' AS g,(x->'values'->>p_right_metric)::numeric AS v,(x->>'source_rows')::bigint AS n FROM jsonb_array_elements(r->'rows') x),
 joined AS (SELECT coalesce(a.g,b.g) AS g,a.v AS lv,b.v AS rv,coalesce(a.n,0) AS ln,coalesce(b.n,0) AS rn FROM left_rows a FULL JOIN right_rows b ON a.g=b.g),
 computed AS (SELECT j.*,CASE p_operation WHEN 'sum' THEN lv+rv WHEN 'difference' THEN lv-rv WHEN 'ratio' THEN lv/nullif(rv,0) WHEN 'ratio_pct' THEN 100*lv/nullif(rv,0) WHEN 'coverage_days' THEN CASE WHEN lv>=0 AND rv>0 THEN lv/rv*extract(epoch FROM p_to-p_from)/86400 END END AS calculated FROM joined j)
 SELECT count(*),coalesce(jsonb_agg(jsonb_build_object('group',g,'values',jsonb_build_object('left_value',lv,'right_value',rv)||CASE WHEN p_operation='side_by_side' THEN '{}'::jsonb ELSE jsonb_build_object('calculation',round(calculated,6)) END,'left_source_rows',ln,'right_source_rows',rn,'source_rows',NULL,'observations','{}'::jsonb) ORDER BY g::text),'[]') INTO n,result FROM computed;
 IF n>100 THEN RAISE EXCEPTION 'aligned comparison returned more than 100 unique groups; narrow the filters'; END IF;
 RETURN jsonb_build_object('version','bi-v1','dataset','aligned_comparison','label',label,'source',(l->>'source')||' | '||(r->>'source'),'note','Left: '||(l->>'note')||' Right: '||(r->>'note')||formula_note||CASE WHEN mixed THEN ' One measure is a current snapshot and the other uses the selected period; they are not two historical snapshots.' ELSE '' END,'snapshot',(l->>'snapshot')::boolean AND (r->>'snapshot')::boolean,'as_of',now(),'from',p_from,'to',p_to,'metrics',metrics,'metric_definitions',defs,'group_by',group_fields,'required_group_by',required,'filters','[]'::jsonb,'having','[]'::jsonb,'sort','group','direction','asc','limit',100,'offset',0,'total_groups',n,'rows',result,'comparison',false,'combined',true,'left_query',p_left,'right_query',p_right,'operation',p_operation,'ranking_note','Full outer alignment on the displayed groups. An absent measure remains unavailable, not zero. Source rows are shown separately.');
END $$;
REVOKE ALL ON FUNCTION public.compare_staff_bi(text,timestamptz,timestamptz,jsonb,jsonb,text,text,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.compare_staff_bi(text,timestamptz,timestamptz,jsonb,jsonb,text,text,text,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
