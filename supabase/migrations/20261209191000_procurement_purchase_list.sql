-- Atomic per-supplier draft creation, with replay protection for ambiguous network responses.
CREATE TABLE private.purchase_list_requests (
  actor_id uuid NOT NULL,
  request_id uuid NOT NULL,
  payload jsonb NOT NULL,
  purchase_order_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id, request_id)
);
REVOKE ALL ON private.purchase_list_requests FROM PUBLIC, anon, authenticated;
ALTER TABLE private.purchase_list_requests ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION public.create_purchase_list_orders(
  p_request_id uuid, p_warehouse_id uuid, p_groups jsonb,
  p_notes text DEFAULT NULL, p_expected_date date DEFAULT NULL, p_submit boolean DEFAULT false
) RETURNS uuid[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_payload jsonb;
  v_record private.purchase_list_requests%ROWTYPE;
  v_group jsonb;
  v_supplier uuid;
  v_po uuid;
  v_ids uuid[] := '{}';
BEGIN
  PERFORM public._require_procurement_staff();
  IF v_actor IS NULL OR p_request_id IS NULL OR p_warehouse_id IS NULL THEN RAISE EXCEPTION 'actor, request and warehouse required'; END IF;
  IF p_groups IS NULL OR jsonb_typeof(p_groups) <> 'array' OR jsonb_array_length(p_groups) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'valid purchase groups required'; END IF;
  v_payload := jsonb_build_object('warehouse',p_warehouse_id,'groups',p_groups,'notes',p_notes,'expected_date',p_expected_date,'submit',p_submit);
  INSERT INTO private.purchase_list_requests(actor_id,request_id,payload) VALUES(v_actor,p_request_id,v_payload)
    ON CONFLICT(actor_id,request_id) DO NOTHING;
  SELECT * INTO v_record FROM private.purchase_list_requests WHERE actor_id=v_actor AND request_id=p_request_id FOR UPDATE;
  IF v_record.payload IS DISTINCT FROM v_payload THEN RAISE EXCEPTION 'request already used for a different purchase list'; END IF;
  IF cardinality(v_record.purchase_order_ids)>0 THEN RETURN v_record.purchase_order_ids; END IF;
  FOR v_group IN SELECT value FROM jsonb_array_elements(p_groups) LOOP
    v_supplier := (v_group->>'supplierId')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.suppliers WHERE id=v_supplier AND is_active AND is_preferred) THEN RAISE EXCEPTION 'active preferred supplier required'; END IF;
    IF jsonb_typeof(v_group->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(v_group->'lines') NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'valid purchase lines required'; END IF;
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(v_group->'lines') AS l(value) WHERE
      (l.value->>'qty')::numeric IS NULL OR (l.value->>'qty')::numeric <= 0 OR
      (l.value->>'unit_price')::numeric IS NULL OR (l.value->>'unit_price')::numeric < 0 OR
      (l.value->>'qty')::numeric::text IN ('NaN','Infinity','-Infinity') OR (l.value->>'unit_price')::numeric::text IN ('NaN','Infinity','-Infinity') OR
      (l.value->>'currency') IS DISTINCT FROM (v_group->>'currency')) THEN RAISE EXCEPTION 'invalid purchase line quantity, price or currency'; END IF;
    IF (v_group->>'exchangeRate')::numeric IS NULL OR (v_group->>'exchangeRate')::numeric<=0 OR (v_group->>'exchangeRate')::numeric::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'positive finite exchange rate required'; END IF;
    v_po := public.create_purchase_order(v_supplier,p_warehouse_id,(v_group->>'currency')::public.currency_code,
      (v_group->>'exchangeRate')::numeric,v_group->'lines',p_notes,p_expected_date,NULL);
    v_ids := array_append(v_ids,v_po);
    IF p_submit THEN PERFORM public.submit_purchase_order(v_po); END IF;
  END LOOP;
  UPDATE private.purchase_list_requests SET purchase_order_ids=v_ids WHERE actor_id=v_actor AND request_id=p_request_id;
  RETURN v_ids;
END $$;
REVOKE ALL ON FUNCTION public.create_purchase_list_orders(uuid,uuid,jsonb,text,date,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_purchase_list_orders(uuid,uuid,jsonb,text,date,boolean) TO authenticated;

-- EPC parts are not automatically stock. Explicit registration creates a zero-on-hand master
-- record with an each UOM, only for authorized warehouse/admin staff.
CREATE FUNCTION public.register_epc_purchase_item(p_oem text,p_description text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE v_id uuid; v_uom uuid; v_oem text := upper(btrim(p_oem));
BEGIN
  IF NOT public.has_staff_role(ARRAY['admin','warehouse']::public.staff_role[]) THEN RAISE EXCEPTION 'warehouse or admin required'; END IF;
  IF v_oem IS NULL OR v_oem !~ '^[A-Z0-9][A-Z0-9 ._/-]{0,31}$' THEN RAISE EXCEPTION 'valid OEM part number required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('gtr-epc-purchase:'||v_oem,0));
  SELECT id INTO v_id FROM public.stock_items WHERE upper(oem_part_number)=v_oem ORDER BY id LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  SELECT id INTO v_uom FROM public.uoms WHERE upper(code) IN ('EA','EACH') ORDER BY CASE WHEN upper(code)='EA' THEN 0 ELSE 1 END LIMIT 1;
  IF v_uom IS NULL THEN RAISE EXCEPTION 'Each unit of measure is not configured'; END IF;
  INSERT INTO public.stock_items(oem_part_number,description,base_uom_id) VALUES(v_oem,left(coalesce(p_description,''),500),v_uom)
    ON CONFLICT(oem_part_number) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN SELECT id INTO v_id FROM public.stock_items WHERE oem_part_number=v_oem; END IF;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.register_epc_purchase_item(text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.register_epc_purchase_item(text,text) TO authenticated;
