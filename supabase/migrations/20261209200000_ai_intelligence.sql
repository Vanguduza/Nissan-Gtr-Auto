BEGIN;
-- Provider metadata is private; Vault encrypts the API key. No browser readback.
CREATE TABLE private.ai_provider_configuration (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  provider text NOT NULL CHECK(provider IN ('gemini','openai','openrouter')),
  model text NOT NULL CHECK(length(model) BETWEEN 1 AND 160),
  secret_id uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NOT NULL
);
REVOKE ALL ON private.ai_provider_configuration FROM PUBLIC, anon, authenticated;
ALTER TABLE private.ai_provider_configuration ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION public.get_ai_provider_status() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE c private.ai_provider_configuration%ROWTYPE;
BEGIN
  IF NOT public.has_staff_role(ARRAY['admin']::public.staff_role[]) THEN RAISE EXCEPTION 'administrator role required'; END IF;
  SELECT * INTO c FROM private.ai_provider_configuration WHERE singleton;
  RETURN jsonb_build_object('configured',FOUND,'provider',c.provider,'model',c.model,'updated_at',c.updated_at);
END $$;
CREATE FUNCTION public.configure_ai_provider(p_provider text,p_model text,p_api_key text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c private.ai_provider_configuration%ROWTYPE; sid uuid;
BEGIN
  IF NOT public.has_staff_role(ARRAY['admin']::public.staff_role[]) OR auth.uid() IS NULL THEN RAISE EXCEPTION 'administrator role required'; END IF;
  IF p_provider IS NULL OR p_provider NOT IN ('gemini','openai','openrouter') OR p_model IS NULL OR p_model !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$' THEN RAISE EXCEPTION 'invalid provider or model'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('gtr-ai-provider',0));
  SELECT * INTO c FROM private.ai_provider_configuration WHERE singleton FOR UPDATE;
  IF p_api_key IS NULL OR btrim(p_api_key)='' THEN
    IF c.secret_id IS NULL OR c.provider IS DISTINCT FROM p_provider THEN RAISE EXCEPTION 'API key required for new provider'; END IF;
    sid := c.secret_id;
  ELSE
    IF length(p_api_key) NOT BETWEEN 10 AND 4096 OR p_api_key ~ '[[:space:]]' THEN RAISE EXCEPTION 'invalid API key format'; END IF;
    IF c.secret_id IS NULL THEN
      sid := vault.create_secret(p_api_key,'gtr_ai_provider_key','AI provider credential',NULL);
    ELSE
      sid := c.secret_id;
      PERFORM vault.update_secret(sid,p_api_key,'gtr_ai_provider_key','AI provider credential',NULL);
    END IF;
  END IF;
  INSERT INTO private.ai_provider_configuration(singleton,provider,model,secret_id,updated_by)
    VALUES(true,p_provider,p_model,sid,auth.uid())
    ON CONFLICT(singleton) DO UPDATE SET provider=excluded.provider,model=excluded.model,secret_id=excluded.secret_id,updated_by=excluded.updated_by,updated_at=now();
  RETURN public.get_ai_provider_status();
END $$;
-- Internal runtime only; no grant to authenticated users, including administrators.
CREATE FUNCTION public.get_ai_runtime_configuration() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'runtime role required'; END IF;
  SELECT jsonb_build_object('provider',c.provider,'model',c.model,'api_key',s.decrypted_secret)
    INTO result FROM private.ai_provider_configuration c JOIN vault.decrypted_secrets s ON s.id=c.secret_id WHERE c.singleton;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.get_ai_provider_status(),public.configure_ai_provider(text,text,text),public.get_ai_runtime_configuration() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_ai_provider_status(),public.configure_ai_provider(text,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_ai_runtime_configuration() TO service_role;

-- Aggregation occurs under the caller's existing role and module permissions.
-- Only aggregate data leaves the database. No customer, employee or courier identities.
CREATE FUNCTION public.get_staff_ai_skill_data(p_skill text,p_from timestamptz,p_to timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE d jsonb; result jsonb; allowed boolean := false; role_ok boolean;
BEGIN
  IF NOT public.is_staff() THEN RAISE EXCEPTION 'staff access required'; END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to<=p_from OR p_to-p_from>interval '366 days' THEN RAISE EXCEPTION 'valid period up to 366 days required'; END IF;
  IF p_skill NOT IN ('business','marketing','finance','hr','sales','items','stock','procurement','logistics','fleet') THEN RAISE EXCEPTION 'unknown specialist'; END IF;
  IF p_skill='hr' THEN
    allowed := public.has_staff_role(ARRAY['admin','hr']::public.staff_role[]) AND private.staff_module_allowed('hr');
    IF allowed THEN
      SELECT jsonb_build_object('workforce_by_status',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) FROM (SELECT status,count(*) AS employee_count FROM public.employees GROUP BY status)x),
        'attendance_by_event',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) FROM (SELECT event_type,count(*) AS event_count FROM public.attendance_events WHERE occurred_at>=p_from AND occurred_at<p_to GROUP BY event_type)x)) INTO result;
    END IF;
  ELSIF p_skill='procurement' THEN
    allowed := public.has_staff_role(ARRAY['admin','warehouse','finance']::public.staff_role[]) AND private.staff_module_allowed('procurement');
    IF allowed THEN
      SELECT jsonb_build_object('orders_by_status',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) FROM (SELECT status,currency,count(*) AS order_count FROM public.purchase_orders WHERE created_at>=p_from AND created_at<p_to GROUP BY status,currency)x),
        'quotations_by_status',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) FROM (SELECT status,currency,count(*) AS quote_count FROM public.supplier_quotations WHERE created_at>=p_from AND created_at<p_to GROUP BY status,currency)x),
        'active_suppliers',(SELECT count(*) FROM public.suppliers WHERE is_active)) INTO result;
    END IF;
  ELSIF p_skill='fleet' THEN
    allowed := public.has_staff_role(ARRAY['admin','warehouse','dispatcher']::public.staff_role[]) AND private.staff_module_allowed('fleet');
    IF allowed THEN SELECT jsonb_build_object('vehicles_by_status',coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb)) INTO result FROM (SELECT status,count(*) AS vehicle_count FROM public.fleet_vehicles GROUP BY status)x; END IF;
  ELSE
    d := public.get_staff_overview_dashboard(p_from,p_to);
    CASE p_skill
      WHEN 'finance' THEN
        allowed := coalesce((d#>>'{permissions,finance}')::boolean,false);
        IF allowed THEN result := public.kpi_finance_performance_v1(p_from,p_to,8); END IF;
      WHEN 'marketing' THEN
        allowed := coalesce((d#>>'{permissions,customers}')::boolean,false);
        result := jsonb_build_object('customers',d#>'{summary,customers}','new_customers',d#>'{summary,new_customers}','previous_customers',d#>'{summary,previous_customers}','segments',d->'customer_segments');
      WHEN 'sales','items' THEN
        allowed := coalesce((d#>>'{permissions,commercial}')::boolean,false);
        result := jsonb_build_object('sales',d#>'{summary,sales}','previous_sales',d#>'{summary,previous_sales}','trend',d->'sales_trend','top_items',d->'top_products');
      WHEN 'stock' THEN
        allowed := coalesce((d#>>'{permissions,inventory}')::boolean,false);
        result := jsonb_build_object('inventory',d->'inventory');
      WHEN 'logistics' THEN
        allowed := coalesce((d#>>'{permissions,logistics}')::boolean,false);
        result := jsonb_build_object('delivery',d->'delivery');
      WHEN 'business' THEN
        allowed := public.has_staff_role(ARRAY['admin','finance']::public.staff_role[]) AND private.staff_module_allowed('analytics');
        result := jsonb_build_object('summary',d->'summary','sales_trend',d->'sales_trend','inventory',d->'inventory','delivery',d->'delivery','payment_mix',d->'payment_mix','customer_segments',d->'customer_segments','permissions',d->'permissions');
    END CASE;
  END IF;
  IF NOT allowed THEN RAISE EXCEPTION 'specialist role or module access required'; END IF;
  RETURN jsonb_build_object('skill',p_skill,'from',p_from,'to',p_to,'data',result);
END $$;
REVOKE ALL ON FUNCTION public.get_staff_ai_skill_data(text,timestamptz,timestamptz) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_staff_ai_skill_data(text,timestamptz,timestamptz) TO authenticated;
COMMIT;
