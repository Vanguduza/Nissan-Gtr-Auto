-- Additive correction: classify a non-match only with complete bounded evidence.
CREATE OR REPLACE FUNCTION private.sweep_bi_monitors(p_now timestamptz DEFAULT now()) RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r private.bi_monitor_rules%ROWTYPE;v jsonb;evidence jsonb;alerts jsonb;state text;f timestamptz;t timestamptz;done int:=0;failed int:=0;paused int:=0;matched int:=0;insufficient int;row_count int;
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
    IF row_count>0 THEN
     state:='attention';
     alerts:=jsonb_build_array(jsonb_build_object('matched_groups',row_count,'action','Review the groups matching your saved thresholds.'));
    ELSE
     -- A filtered empty result cannot distinguish a safe threshold from missing evidence.
     evidence:=private.bi_execute_query_v2(r.scope,f,t,(r.query-'having')||'{"limit":100,"offset":0}'::jsonb,r.warehouse_id);
     state:=CASE WHEN (evidence->>'total_groups')::int BETWEEN 1 AND 100
      AND jsonb_array_length(evidence->'rows')=(evidence->>'total_groups')::int
      AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(evidence->'rows') x
       WHERE coalesce((x->>'source_rows')::bigint,0)=0
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v->'having') h WHERE x->'values'->>(h->>'metric') IS NULL)
       OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(evidence->'base_metrics') m
                  WHERE coalesce((x->'observations'->>m)::bigint,0) IS DISTINCT FROM (x->>'source_rows')::bigint)
      ) THEN 'clear' ELSE 'incomplete' END;
     v:=v||jsonb_build_object('threshold_evidence',jsonb_build_object('evaluated_groups',evidence->'total_groups','complete',state='clear'));
    END IF;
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
