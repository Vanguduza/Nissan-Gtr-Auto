-- Preserve caller-selected courier preferences on the durable request, without
-- letting repeated requests overwrite an already claimed workflow.
ALTER TABLE private.delivery_dispatch_requests
 ADD COLUMN preferred_driver_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
 ADD COLUMN offer_timeout_seconds integer NOT NULL DEFAULT 30 CHECK (offer_timeout_seconds BETWEEN 1 AND 300);

CREATE FUNCTION public.gtr_dispatch_request_with_options(
 p_job_id uuid,p_preferred_driver_id uuid DEFAULT NULL,p_offer_timeout_seconds integer DEFAULT 30
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j public.delivery_jobs%ROWTYPE; r private.delivery_dispatch_requests%ROWTYPE;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' AND
    (auth.uid() IS NULL OR NOT COALESCE(public.has_staff_role(ARRAY['admin','warehouse','dispatcher']::public.staff_role[]),false)) THEN
   RAISE EXCEPTION 'dispatcher, warehouse, or admin role required' USING ERRCODE='42501';
 END IF;
 IF p_offer_timeout_seconds IS NULL OR p_offer_timeout_seconds NOT BETWEEN 1 AND 300 THEN
   RAISE EXCEPTION 'invalid courier offer timeout' USING ERRCODE='22023';
 END IF;
 SELECT * INTO STRICT j FROM public.delivery_jobs WHERE id=p_job_id FOR UPDATE;
 IF j.status IN ('completed','failed') THEN
   RETURN jsonb_build_object('state','closed','request_id',NULL,'assignee_driver_id',NULL);
 ELSIF j.assignee_user_id IS NOT NULL THEN
   RETURN jsonb_build_object('state','assigned','request_id',NULL,'assignee_driver_id',j.assignee_user_id);
 END IF;
 IF p_preferred_driver_id IS NOT NULL AND NOT EXISTS(
   SELECT FROM public.staff_roles WHERE user_id=p_preferred_driver_id AND role='driver'
 ) THEN RAISE EXCEPTION 'preferred courier must have driver role' USING ERRCODE='22023'; END IF;
 INSERT INTO private.delivery_dispatch_requests(job_id,preferred_driver_id,offer_timeout_seconds)
 VALUES(p_job_id,p_preferred_driver_id,p_offer_timeout_seconds) ON CONFLICT(job_id) DO NOTHING;
 SELECT * INTO STRICT r FROM private.delivery_dispatch_requests WHERE job_id=p_job_id;
 RETURN jsonb_build_object('state','queued','request_id',r.request_id,'assignee_driver_id',NULL,
   'preferred_driver_id',r.preferred_driver_id,'offer_timeout_seconds',r.offer_timeout_seconds,
   'options_match',r.preferred_driver_id IS NOT DISTINCT FROM p_preferred_driver_id AND r.offer_timeout_seconds=p_offer_timeout_seconds);
END $$;
REVOKE ALL ON FUNCTION public.gtr_dispatch_request_with_options(uuid,uuid,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.gtr_dispatch_request_with_options(uuid,uuid,integer) TO authenticated,service_role;

-- Keep the existing one-argument API available to callers of the previous migration.
CREATE OR REPLACE FUNCTION public.gtr_dispatch_request(p_job_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 RETURN (public.gtr_dispatch_request_with_options(p_job_id,NULL,30)->>'request_id')::uuid;
END $$;
REVOKE ALL ON FUNCTION public.gtr_dispatch_request(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.gtr_dispatch_request(uuid) TO authenticated,service_role;

-- Do not change the return type of the existing worker RPC; new workers read v2.
CREATE FUNCTION public.gtr_dispatch_pending_requests_v2(p_limit integer DEFAULT 20)
RETURNS TABLE(job_id uuid,request_id uuid,preferred_driver_id uuid,offer_timeout_seconds integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN
   RAISE EXCEPTION 'dispatch worker required' USING ERRCODE='42501';
 END IF;
 RETURN QUERY SELECT r.job_id,r.request_id,r.preferred_driver_id,r.offer_timeout_seconds
 FROM private.delivery_dispatch_requests r WHERE r.not_before<=statement_timestamp()
 ORDER BY r.not_before,r.created_at,r.job_id LIMIT greatest(1,least(coalesce(p_limit,20),100));
END $$;
REVOKE ALL ON FUNCTION public.gtr_dispatch_pending_requests_v2(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.gtr_dispatch_pending_requests_v2(integer) TO service_role;

