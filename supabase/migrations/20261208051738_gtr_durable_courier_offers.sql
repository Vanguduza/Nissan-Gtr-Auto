-- Candidate: durable explicit courier offers; no production execution.
-- Existing immediate assignment remains a separate mode for unclaimed jobs.
CREATE TABLE private.delivery_dispatch_cycles (
  job_id uuid PRIMARY KEY REFERENCES public.delivery_jobs(id) ON DELETE CASCADE,
  run_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('active','queued','assigned','closed')),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE private.delivery_dispatch_cycles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.delivery_dispatch_cycles FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE private.delivery_dispatch_offers (
  id uuid PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES private.delivery_dispatch_cycles(job_id) ON DELETE CASCADE,
  run_id uuid NOT NULL,
  driver_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state IN ('pending','accept','reject','timeout','cancelled')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  responded_at timestamptz,
  UNIQUE (job_id,run_id,driver_id)
);
CREATE UNIQUE INDEX delivery_dispatch_one_pending_offer
  ON private.delivery_dispatch_offers(job_id) WHERE state='pending';
CREATE INDEX delivery_dispatch_driver_pending
  ON private.delivery_dispatch_offers(driver_id,expires_at) WHERE state='pending';
ALTER TABLE private.delivery_dispatch_offers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.delivery_dispatch_offers FROM PUBLIC, anon, authenticated, service_role;

-- Production mode remains opt-in until the courier client and worker are live.
CREATE TABLE private.delivery_dispatch_settings (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 offer_online_jobs boolean NOT NULL DEFAULT false
);
INSERT INTO private.delivery_dispatch_settings(singleton) VALUES(true);
ALTER TABLE private.delivery_dispatch_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.delivery_dispatch_settings FROM PUBLIC,anon,authenticated,service_role;

CREATE TABLE private.delivery_dispatch_requests (
 job_id uuid PRIMARY KEY REFERENCES public.delivery_jobs(id) ON DELETE CASCADE,
 request_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
 not_before timestamptz NOT NULL DEFAULT clock_timestamp(),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX delivery_dispatch_requests_due ON private.delivery_dispatch_requests(not_before,created_at);
ALTER TABLE private.delivery_dispatch_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.delivery_dispatch_requests FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.dispatch_result(p_state text,p_assignee uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path='' AS $$
 SELECT jsonb_build_object('state',p_state,'assignee_driver_id',p_assignee)
$$;
REVOKE ALL ON FUNCTION private.dispatch_result(text,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.gtr_dispatch_begin(p_job_id uuid,p_run_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j public.delivery_jobs%ROWTYPE; c private.delivery_dispatch_cycles%ROWTYPE;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'dispatch worker required' USING ERRCODE='42501'; END IF;
 IF p_run_id IS NULL THEN RAISE EXCEPTION 'run id required'; END IF;
 SELECT * INTO STRICT j FROM public.delivery_jobs WHERE id=p_job_id FOR UPDATE;
 IF j.status IN ('completed','failed') THEN RETURN private.dispatch_result('closed'); END IF;
 IF j.assignee_user_id IS NOT NULL THEN RETURN private.dispatch_result('assigned',j.assignee_user_id); END IF;
 SELECT * INTO c FROM private.delivery_dispatch_cycles WHERE job_id=p_job_id;
 IF FOUND AND c.state='active' AND c.run_id IS DISTINCT FROM p_run_id THEN
   RAISE EXCEPTION 'another dispatch run owns this job' USING ERRCODE='55000';
 END IF;
 IF FOUND AND c.run_id=p_run_id AND c.state<>'active' THEN
   RETURN private.dispatch_result(CASE WHEN c.state='assigned' THEN 'closed' ELSE c.state END);
 END IF;
 INSERT INTO private.delivery_dispatch_cycles(job_id,run_id,state) VALUES(p_job_id,p_run_id,'active')
 ON CONFLICT(job_id) DO UPDATE SET run_id=EXCLUDED.run_id,state='active',updated_at=clock_timestamp();
 RETURN private.dispatch_result('ready');
END $$;
REVOKE ALL ON FUNCTION public.gtr_dispatch_begin(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.gtr_dispatch_begin(uuid,uuid) TO service_role;

CREATE FUNCTION public.gtr_dispatch_offer(p_job_id uuid,p_run_id uuid,p_offer_id uuid,p_driver_id uuid,p_timeout_seconds integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j public.delivery_jobs%ROWTYPE; c private.delivery_dispatch_cycles%ROWTYPE; o private.delivery_dispatch_offers%ROWTYPE;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'dispatch worker required' USING ERRCODE='42501'; END IF;
 IF p_timeout_seconds IS NULL OR p_timeout_seconds NOT BETWEEN 1 AND 300 OR p_offer_id IS NULL OR p_driver_id IS NULL THEN
   RAISE EXCEPTION 'invalid offer parameters';
 END IF;
 SELECT * INTO STRICT j FROM public.delivery_jobs WHERE id=p_job_id FOR UPDATE;
 IF j.status IN ('completed','failed') THEN RETURN private.dispatch_result('closed'); END IF;
 IF j.assignee_user_id IS NOT NULL THEN RETURN private.dispatch_result('assigned',j.assignee_user_id); END IF;
 SELECT * INTO STRICT c FROM private.delivery_dispatch_cycles WHERE job_id=p_job_id;
 IF c.run_id IS DISTINCT FROM p_run_id OR c.state<>'active' THEN RAISE EXCEPTION 'inactive dispatch run'; END IF;
 UPDATE private.delivery_dispatch_offers SET state='timeout',responded_at=clock_timestamp()
 WHERE job_id=p_job_id AND state='pending' AND expires_at<=clock_timestamp();
 SELECT * INTO o FROM private.delivery_dispatch_offers WHERE id=p_offer_id;
 IF FOUND THEN
   IF (o.job_id,o.run_id,o.driver_id) IS DISTINCT FROM (p_job_id,p_run_id,p_driver_id) THEN RAISE EXCEPTION 'offer identity collision'; END IF;
   RETURN private.dispatch_result(CASE WHEN o.state='accept' THEN 'closed' ELSE o.state END);
 END IF;
 IF EXISTS(SELECT FROM private.delivery_dispatch_offers WHERE job_id=p_job_id AND state='pending') THEN
   RAISE EXCEPTION 'job already has a pending offer';
 END IF;
 IF EXISTS(SELECT FROM private.delivery_dispatch_offers WHERE job_id=p_job_id AND run_id=p_run_id AND driver_id=p_driver_id) THEN
   RAISE EXCEPTION 'driver already tried in this run';
 END IF;
 IF NOT EXISTS(SELECT FROM public.profiles WHERE id=p_driver_id AND NOT must_change_password) OR NOT COALESCE(public._driver_eligible_for_assign(p_driver_id,clock_timestamp()),false) THEN
   INSERT INTO private.delivery_dispatch_offers(id,job_id,run_id,driver_id,state,expires_at,responded_at)
   VALUES(p_offer_id,p_job_id,p_run_id,p_driver_id,'reject',clock_timestamp()+make_interval(secs=>p_timeout_seconds),clock_timestamp());
   RETURN private.dispatch_result('reject');
 END IF;
 INSERT INTO private.delivery_dispatch_offers(id,job_id,run_id,driver_id,state,expires_at)
 VALUES(p_offer_id,p_job_id,p_run_id,p_driver_id,'pending',clock_timestamp()+make_interval(secs=>p_timeout_seconds));
 RETURN private.dispatch_result('pending');
END $$;
REVOKE ALL ON FUNCTION public.gtr_dispatch_offer(uuid,uuid,uuid,uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.gtr_dispatch_offer(uuid,uuid,uuid,uuid,integer) TO service_role;

CREATE FUNCTION public.gtr_dispatch_poll(p_job_id uuid,p_run_id uuid,p_offer_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j public.delivery_jobs%ROWTYPE; c private.delivery_dispatch_cycles%ROWTYPE; o private.delivery_dispatch_offers%ROWTYPE;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'dispatch worker required' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT j FROM public.delivery_jobs WHERE id=p_job_id FOR UPDATE;
 SELECT * INTO STRICT c FROM private.delivery_dispatch_cycles WHERE job_id=p_job_id;
 SELECT * INTO STRICT o FROM private.delivery_dispatch_offers WHERE id=p_offer_id AND job_id=p_job_id AND run_id=p_run_id;
 IF c.run_id IS DISTINCT FROM p_run_id THEN RAISE EXCEPTION 'stale dispatch run'; END IF;
 IF j.status IN ('completed','failed') OR j.assignee_user_id IS NOT NULL THEN
   UPDATE private.delivery_dispatch_offers SET state='cancelled',responded_at=clock_timestamp() WHERE id=p_offer_id AND state='pending';
   UPDATE private.delivery_dispatch_cycles SET state=CASE WHEN j.status IN ('completed','failed') THEN 'closed' ELSE 'assigned' END,updated_at=clock_timestamp() WHERE job_id=p_job_id;
   IF j.status IN ('completed','failed') THEN RETURN private.dispatch_result('closed'); END IF;
   RETURN private.dispatch_result('assigned',j.assignee_user_id);
 END IF;
 IF o.state='accept' THEN RETURN private.dispatch_result('closed'); END IF;
 IF o.state='pending' AND o.expires_at<=clock_timestamp() THEN
   UPDATE private.delivery_dispatch_offers SET state='timeout',responded_at=clock_timestamp() WHERE id=p_offer_id RETURNING * INTO o;
 END IF;
 RETURN private.dispatch_result(o.state);
END $$;
REVOKE ALL ON FUNCTION public.gtr_dispatch_poll(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.gtr_dispatch_poll(uuid,uuid,uuid) TO service_role;

CREATE FUNCTION public.gtr_dispatch_finish(p_job_id uuid,p_run_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j public.delivery_jobs%ROWTYPE; c private.delivery_dispatch_cycles%ROWTYPE; s text;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'dispatch worker required' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT j FROM public.delivery_jobs WHERE id=p_job_id FOR UPDATE;
 SELECT * INTO STRICT c FROM private.delivery_dispatch_cycles WHERE job_id=p_job_id;
 IF c.run_id IS DISTINCT FROM p_run_id THEN RAISE EXCEPTION 'stale dispatch run'; END IF;
 UPDATE private.delivery_dispatch_offers SET state='timeout',responded_at=clock_timestamp()
 WHERE job_id=p_job_id AND state='pending' AND expires_at<=clock_timestamp();
 IF j.status IN ('completed','failed') THEN s:='closed';
 ELSIF j.assignee_user_id IS NOT NULL THEN s:='assigned';
 ELSE
   IF EXISTS(SELECT FROM private.delivery_dispatch_offers WHERE job_id=p_job_id AND state='pending') THEN
     RAISE EXCEPTION 'cannot queue while an offer is pending';
   END IF;
   s:='queued';
 END IF;
 IF s<>'queued' THEN
   UPDATE private.delivery_dispatch_offers SET state='cancelled',responded_at=clock_timestamp() WHERE job_id=p_job_id AND state='pending';
 END IF;
 UPDATE private.delivery_dispatch_cycles SET state=s,updated_at=clock_timestamp() WHERE job_id=p_job_id;
 RETURN private.dispatch_result(s,CASE WHEN s='assigned' THEN j.assignee_user_id ELSE NULL END);
END $$;
REVOKE ALL ON FUNCTION public.gtr_dispatch_finish(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.gtr_dispatch_finish(uuid,uuid) TO service_role;

CREATE FUNCTION public.gtr_list_my_delivery_offers()
RETURNS TABLE(offer_id uuid,job_id uuid,document_number text,expires_at timestamptz,pickup_lat double precision,pickup_lng double precision,dropoff_lat double precision,dropoff_lng double precision)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT COALESCE(public.has_staff_role(ARRAY['driver']::public.staff_role[]),false) THEN
   RAISE EXCEPTION 'driver role required' USING ERRCODE='42501';
 END IF;
 RETURN QUERY SELECT o.id,o.job_id,j.document_number,o.expires_at,j.pickup_lat,j.pickup_lng,j.dropoff_lat,j.dropoff_lng
 FROM private.delivery_dispatch_offers o JOIN private.delivery_dispatch_cycles c ON c.job_id=o.job_id AND c.run_id=o.run_id
 JOIN public.delivery_jobs j ON j.id=o.job_id
 WHERE o.driver_id=auth.uid() AND o.state='pending' AND o.expires_at>statement_timestamp()
 AND c.state='active' AND j.assignee_user_id IS NULL AND j.status NOT IN ('completed','failed')
 ORDER BY o.expires_at,o.id;
END $$;
REVOKE ALL ON FUNCTION public.gtr_list_my_delivery_offers() FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.gtr_list_my_delivery_offers() TO authenticated;

CREATE FUNCTION public.gtr_respond_delivery_offer(p_offer_id uuid,p_decision text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j public.delivery_jobs%ROWTYPE; c private.delivery_dispatch_cycles%ROWTYPE; o private.delivery_dispatch_offers%ROWTYPE; v_job uuid; v_uid uuid:=auth.uid(); s text;
BEGIN
 IF v_uid IS NULL OR NOT COALESCE(public.has_staff_role(ARRAY['driver']::public.staff_role[]),false) THEN
   RAISE EXCEPTION 'driver role required' USING ERRCODE='42501';
 END IF;
 IF p_decision IS NULL OR p_decision NOT IN ('accept','reject') THEN RAISE EXCEPTION 'invalid decision'; END IF;
 SELECT job_id INTO v_job FROM private.delivery_dispatch_offers WHERE id=p_offer_id AND driver_id=v_uid;
 IF NOT FOUND THEN RAISE EXCEPTION 'offer not found' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT j FROM public.delivery_jobs WHERE id=v_job FOR UPDATE;
 SELECT * INTO STRICT c FROM private.delivery_dispatch_cycles WHERE job_id=v_job;
 SELECT * INTO STRICT o FROM private.delivery_dispatch_offers WHERE id=p_offer_id AND driver_id=v_uid;
 IF o.state<>'pending' THEN RETURN private.dispatch_result(o.state,CASE WHEN o.state='accept' AND j.assignee_user_id=v_uid THEN v_uid ELSE NULL END); END IF;
 IF c.run_id IS DISTINCT FROM o.run_id OR c.state<>'active' OR j.status IN ('completed','failed') OR j.assignee_user_id IS NOT NULL THEN
   s:='cancelled';
 ELSIF o.expires_at<=clock_timestamp() THEN s:='timeout';
 ELSIF p_decision='reject' THEN s:='reject';
 ELSE
   -- Lock the driver's presence row before checking capacity. Never replace a
   -- manual assignment, accept a stale offer or assign a different driver.
   PERFORM 1 FROM public.driver_presence WHERE user_id=v_uid FOR UPDATE;
   IF NOT FOUND OR NOT COALESCE(public._driver_eligible_for_assign(v_uid,clock_timestamp()),false) THEN s:='reject';
   ELSIF o.expires_at<=clock_timestamp() THEN s:='timeout';
   ELSE
     PERFORM public._logistics_begin_rpc();
     UPDATE public.delivery_jobs SET assignee_user_id=v_uid,updated_at=clock_timestamp() WHERE id=v_job;
     PERFORM set_config('app.logistics_rpc','0',true);
     UPDATE private.delivery_dispatch_cycles SET state='assigned',updated_at=clock_timestamp() WHERE job_id=v_job;
     s:='accept';
   END IF;
 END IF;
 UPDATE private.delivery_dispatch_offers SET state=s,responded_at=clock_timestamp() WHERE id=p_offer_id;
 RETURN private.dispatch_result(s,CASE WHEN s='accept' THEN v_uid ELSE NULL END);
END $$;
REVOKE ALL ON FUNCTION public.gtr_respond_delivery_offer(uuid,text) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.gtr_respond_delivery_offer(uuid,text) TO authenticated;


-- Preserve canonical legacy behavior except for explicit offer-mode claims.
CREATE OR REPLACE FUNCTION public._try_auto_assign_delivery_job(p_delivery_job_id uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_job public.delivery_jobs%ROWTYPE;
  v_driver UUID;
  v_pickup_lat DOUBLE PRECISION;
  v_pickup_lng DOUBLE PRECISION;
BEGIN
  SELECT * INTO v_job
  FROM public.delivery_jobs
  WHERE id = p_delivery_job_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_job.assignee_user_id IS NOT NULL THEN
    RETURN v_job.assignee_user_id;
  END IF;
  -- Explicit offer-mode jobs stay unassigned after rejects/timeouts.
  IF EXISTS(SELECT FROM private.delivery_dispatch_requests WHERE job_id=p_delivery_job_id) OR EXISTS(SELECT FROM private.delivery_dispatch_cycles WHERE job_id=p_delivery_job_id AND state IN ('active','queued')) THEN
    RETURN NULL;
  END IF;
  IF v_job.status IN ('completed', 'failed') THEN
    RETURN NULL;
  END IF;

  -- Only posted storefront dispatch invoices participate in the opt-in mode.
  IF EXISTS(SELECT FROM private.delivery_dispatch_settings WHERE singleton AND offer_online_jobs)
     AND EXISTS(SELECT FROM public.delivery_notes dn WHERE dn.id=v_job.delivery_note_id
       AND public._invoice_is_storefront_dispatch(dn.sales_invoice_id)) THEN
    INSERT INTO private.delivery_dispatch_requests(job_id) VALUES(p_delivery_job_id)
      ON CONFLICT(job_id) DO NOTHING;
    RETURN NULL;
  END IF;

  v_pickup_lat := v_job.pickup_lat;
  v_pickup_lng := v_job.pickup_lng;

  SELECT dp.user_id INTO v_driver
  FROM public.driver_presence dp
  JOIN public.staff_roles sr
    ON sr.user_id = dp.user_id AND sr.role = 'driver'
  WHERE dp.status IN ('available', 'on_duty')
    AND public._driver_shift_active(dp.shift_starts_at, dp.shift_ends_at, now())
    AND public._driver_open_job_count(dp.user_id) < dp.capacity
  ORDER BY
    (public._haversine_meters(
      v_pickup_lat, v_pickup_lng, dp.last_lat, dp.last_lng
    ) IS NULL) ASC,
    public._haversine_meters(
      v_pickup_lat, v_pickup_lng, dp.last_lat, dp.last_lng
    ) ASC NULLS LAST,
    dp.last_seen_at DESC NULLS LAST
  LIMIT 1;

  IF v_driver IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE public.delivery_jobs
  SET assignee_user_id = v_driver, updated_at = now()
  WHERE id = p_delivery_job_id;

  RETURN v_driver;
EXCEPTION
  WHEN OTHERS THEN
    RETURN NULL; -- fail soft
END;
$$;

-- Preserve canonical legacy behavior except for explicit offer-mode claims.
CREATE OR REPLACE FUNCTION public.assign_delivery_job(p_delivery_job_id uuid, p_assignee_user_id uuid, p_override boolean DEFAULT false) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_job public.delivery_jobs%ROWTYPE;
BEGIN
  PERFORM public._logistics_begin_rpc();
  PERFORM public._require_dispatcher_staff();

  IF p_assignee_user_id IS NULL THEN
    RAISE EXCEPTION 'assignee_user_id required';
  END IF;

  SELECT * INTO v_job FROM public.delivery_jobs WHERE id = p_delivery_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'delivery job not found';
  END IF;
  IF v_job.status IN ('completed', 'failed') THEN
    RAISE EXCEPTION 'cannot assign terminal delivery job';
  END IF;

  -- Preserve human dispatch overrides; automatic service calls must not bypass offers.
  IF auth.role()='service_role' AND (EXISTS(SELECT FROM private.delivery_dispatch_requests WHERE job_id=p_delivery_job_id) OR EXISTS(SELECT FROM private.delivery_dispatch_cycles WHERE job_id=p_delivery_job_id AND state IN ('active','queued'))) THEN
    RAISE EXCEPTION 'explicit courier offer cycle owns this job';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.staff_roles
    WHERE user_id = p_assignee_user_id AND role = 'driver'
  ) THEN
    RAISE EXCEPTION 'assignee must have driver staff role';
  END IF;

  IF NOT COALESCE(p_override, false)
     AND NOT public._driver_eligible_for_assign(p_assignee_user_id) THEN
    RAISE EXCEPTION
      'assignee not eligible (need available/on_duty, capacity, shift); use override=true';
  END IF;

  UPDATE public.delivery_jobs
  SET
    assignee_user_id = p_assignee_user_id,
    updated_at = now()
  WHERE id = p_delivery_job_id;

  RETURN p_delivery_job_id;
END;
$$;
-- Explicit cancellation preserves queued state; no automatic reassignment.
CREATE FUNCTION public.gtr_dispatch_cancel(p_job_id uuid,p_run_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j public.delivery_jobs%ROWTYPE; c private.delivery_dispatch_cycles%ROWTYPE; s text;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'dispatch worker required' USING ERRCODE='42501'; END IF;
 SELECT * INTO j FROM public.delivery_jobs WHERE id=p_job_id FOR UPDATE;
 IF NOT FOUND THEN RETURN private.dispatch_result('closed'); END IF;
 SELECT * INTO c FROM private.delivery_dispatch_cycles WHERE job_id=p_job_id;
 IF NOT FOUND OR c.run_id IS DISTINCT FROM p_run_id THEN
   RETURN private.dispatch_result('closed');
 END IF;
 UPDATE private.delivery_dispatch_offers SET state='cancelled',responded_at=clock_timestamp()
 WHERE job_id=p_job_id AND run_id=p_run_id AND state='pending';
 IF j.status IN ('completed','failed') THEN s:='closed';
 ELSIF j.assignee_user_id IS NOT NULL THEN s:='assigned';
 ELSE s:='queued';
 END IF;
 UPDATE private.delivery_dispatch_cycles SET state=s,updated_at=clock_timestamp() WHERE job_id=p_job_id;
 RETURN private.dispatch_result(s,CASE WHEN s='assigned' THEN j.assignee_user_id ELSE NULL END);
END $$;
REVOKE ALL ON FUNCTION public.gtr_dispatch_cancel(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.gtr_dispatch_cancel(uuid,uuid) TO service_role;


-- Explicit dispatch requests may also be submitted by the existing dispatcher role.
CREATE FUNCTION public.gtr_dispatch_request(p_job_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j public.delivery_jobs%ROWTYPE; req uuid;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN PERFORM public._require_dispatcher_staff(); END IF;
 SELECT * INTO STRICT j FROM public.delivery_jobs WHERE id=p_job_id FOR UPDATE;
 IF j.status IN ('completed','failed') OR j.assignee_user_id IS NOT NULL THEN RETURN NULL; END IF;
 INSERT INTO private.delivery_dispatch_requests(job_id) VALUES(p_job_id)
 ON CONFLICT(job_id) DO NOTHING;
 SELECT request_id INTO STRICT req FROM private.delivery_dispatch_requests WHERE job_id=p_job_id;
 RETURN req;
END $$;
REVOKE ALL ON FUNCTION public.gtr_dispatch_request(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.gtr_dispatch_request(uuid) TO authenticated,service_role;

CREATE FUNCTION public.gtr_dispatch_pending_requests(p_limit integer DEFAULT 20)
RETURNS TABLE(job_id uuid,request_id uuid) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'dispatch worker required' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT r.job_id,r.request_id FROM private.delivery_dispatch_requests r
 WHERE r.not_before<=statement_timestamp()
 ORDER BY r.not_before,r.created_at,r.job_id LIMIT greatest(1,least(coalesce(p_limit,20),100));
END $$;
REVOKE ALL ON FUNCTION public.gtr_dispatch_pending_requests(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.gtr_dispatch_pending_requests(integer) TO service_role;

-- Caller must have described the matching execution as terminal in Temporal.
-- A stable request ID is used as the workflow ID; repeated settlement is harmless.
CREATE FUNCTION public.gtr_dispatch_settle_request(p_job_id uuid,p_request_id uuid,p_run_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j public.delivery_jobs%ROWTYPE; r private.delivery_dispatch_requests%ROWTYPE; c private.delivery_dispatch_cycles%ROWTYPE;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'dispatch worker required' USING ERRCODE='42501'; END IF;
 IF p_request_id IS NULL OR p_run_id IS NULL THEN RAISE EXCEPTION 'execution identity required'; END IF;
 SELECT * INTO j FROM public.delivery_jobs WHERE id=p_job_id FOR UPDATE;
 IF NOT FOUND THEN RETURN 'gone'; END IF;
 SELECT * INTO r FROM private.delivery_dispatch_requests WHERE job_id=p_job_id;
 IF NOT FOUND OR r.request_id IS DISTINCT FROM p_request_id THEN RETURN 'stale'; END IF;
 IF j.status IN ('completed','failed') OR j.assignee_user_id IS NOT NULL THEN
   DELETE FROM private.delivery_dispatch_requests WHERE job_id=p_job_id;
   RETURN 'done';
 END IF;
 SELECT * INTO c FROM private.delivery_dispatch_cycles WHERE job_id=p_job_id;
 IF FOUND AND c.state='active' AND c.run_id IS DISTINCT FROM p_run_id THEN
   UPDATE private.delivery_dispatch_requests SET not_before=clock_timestamp()+interval '2 minutes' WHERE job_id=p_job_id;
   RETURN 'owned';
 END IF;
 PERFORM public.gtr_dispatch_cancel(p_job_id,p_run_id);
 UPDATE private.delivery_dispatch_requests SET request_id=gen_random_uuid(),not_before=clock_timestamp()+interval '2 minutes' WHERE job_id=p_job_id;
 RETURN 'requeued';
END $$;
REVOKE ALL ON FUNCTION public.gtr_dispatch_settle_request(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.gtr_dispatch_settle_request(uuid,uuid,uuid) TO service_role;
