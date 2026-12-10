-- Configurable referrals; no liability or reward promise until finance enables
-- the programme. One claim per new customer; staff approval posts through the
-- existing loyalty ledger and accounting API, never directly to balances.
CREATE TABLE private.storefront_referral_settings (
 id integer PRIMARY KEY CHECK(id=1),enabled boolean NOT NULL DEFAULT false,
 referrer_points numeric(12,2) NOT NULL DEFAULT 0 CHECK(referrer_points>=0),
 newcomer_points numeric(12,2) NOT NULL DEFAULT 0 CHECK(newcomer_points>=0),
 minimum_usd numeric(12,2) NOT NULL DEFAULT 0 CHECK(minimum_usd>=0),
 review_days integer NOT NULL DEFAULT 0 CHECK(review_days BETWEEN 0 AND 365),
 CHECK(NOT enabled OR (referrer_points+newcomer_points>0 AND minimum_usd>0))
);
INSERT INTO private.storefront_referral_settings(id) VALUES(1);
CREATE TABLE private.storefront_referral_codes (
 customer_id uuid PRIMARY KEY REFERENCES public.customers(id),
 code text UNIQUE NOT NULL DEFAULT upper(left(replace(gen_random_uuid()::text,'-',''),16)) CHECK(code ~ '^[A-F0-9]{16}$')
);
CREATE TABLE private.storefront_referral_claims (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), referrer_id uuid NOT NULL REFERENCES public.customers(id),
 newcomer_id uuid UNIQUE NOT NULL REFERENCES public.customers(id),
 referrer_points numeric(12,2) NOT NULL CHECK(referrer_points>=0),
 newcomer_points numeric(12,2) NOT NULL CHECK(newcomer_points>=0),
 minimum_usd numeric(12,2) NOT NULL CHECK(minimum_usd>0),
 review_days integer NOT NULL CHECK(review_days BETWEEN 0 AND 365),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','rejected')),
 qualifying_invoice_id uuid UNIQUE REFERENCES public.sales_invoices(id),
 referrer_ledger_id uuid REFERENCES public.loyalty_ledger(id),
 newcomer_ledger_id uuid REFERENCES public.loyalty_ledger(id),
 created_at timestamptz NOT NULL DEFAULT now(), reviewed_at timestamptz, reviewed_by uuid,
 CHECK(referrer_id<>newcomer_id)
);
ALTER TABLE private.storefront_referral_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.storefront_referral_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.storefront_referral_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.storefront_referral_settings,private.storefront_referral_codes,private.storefront_referral_claims FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.get_my_storefront_referral() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c uuid:=public._current_customer_id(); s private.storefront_referral_settings%ROWTYPE; v_code text;
BEGIN
 IF c IS NULL OR public.is_staff() THEN RETURN NULL; END IF;
 SELECT * INTO STRICT s FROM private.storefront_referral_settings WHERE id=1;
 IF s.enabled THEN
  INSERT INTO private.storefront_referral_codes(customer_id) VALUES(c) ON CONFLICT(customer_id) DO NOTHING;
 END IF;
 SELECT code INTO v_code FROM private.storefront_referral_codes WHERE customer_id=c;
 RETURN jsonb_build_object('enabled',s.enabled,'code',v_code,'referrer_points',s.referrer_points,'newcomer_points',s.newcomer_points,'minimum_usd',s.minimum_usd,'review_days',s.review_days,
 'claimed',(SELECT state FROM private.storefront_referral_claims WHERE newcomer_id=c),
 'can_claim',s.enabled AND NOT EXISTS(SELECT 1 FROM private.storefront_referral_claims WHERE newcomer_id=c) AND NOT EXISTS(SELECT 1 FROM public.sales_invoices WHERE customer_id=c AND doc_type='invoice' AND status='posted'),
 'pending',(SELECT count(*) FROM private.storefront_referral_claims WHERE referrer_id=c AND state='pending'),
 'approved',(SELECT count(*) FROM private.storefront_referral_claims WHERE referrer_id=c AND state='approved'));
END $$;
REVOKE ALL ON FUNCTION public.get_my_storefront_referral() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_my_storefront_referral() TO authenticated;

CREATE FUNCTION public.claim_storefront_referral(p_code text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c uuid:=public._current_customer_id(); ref uuid; s private.storefront_referral_settings%ROWTYPE; v_id uuid;
BEGIN
 IF c IS NULL OR public.is_staff() THEN RAISE EXCEPTION 'customer account required'; END IF;
 IF coalesce(upper(trim(p_code)),'') !~ '^[A-F0-9]{16}$' THEN RAISE EXCEPTION 'Referral code unavailable'; END IF;
 PERFORM 1 FROM public.customers WHERE id=c FOR UPDATE;
 SELECT * INTO STRICT s FROM private.storefront_referral_settings WHERE id=1;
 IF NOT s.enabled THEN RAISE EXCEPTION 'Referral programme unavailable'; END IF;
 IF EXISTS(SELECT 1 FROM public.sales_invoices WHERE customer_id=c AND doc_type='invoice' AND status='posted') OR EXISTS(SELECT 1 FROM private.storefront_referral_claims WHERE newcomer_id=c) THEN RAISE EXCEPTION 'Referral eligibility unavailable'; END IF;
 SELECT customer_id INTO ref FROM private.storefront_referral_codes WHERE code=upper(trim(p_code));
 IF ref IS NULL OR ref=c OR EXISTS(SELECT 1 FROM public.customers a JOIN public.customers b ON b.id=ref WHERE a.id=c AND (b.profile_id IS NULL OR a.profile_id=b.profile_id OR (nullif(trim(a.phone_e164),'') IS NOT NULL AND a.phone_e164=b.phone_e164) OR (nullif(trim(a.email),'') IS NOT NULL AND lower(trim(a.email))=lower(trim(b.email))))) THEN RAISE EXCEPTION 'Referral code unavailable'; END IF;
 INSERT INTO private.storefront_referral_claims(referrer_id,newcomer_id,referrer_points,newcomer_points,minimum_usd,review_days)
 VALUES(ref,c,s.referrer_points,s.newcomer_points,s.minimum_usd,s.review_days) RETURNING id INTO v_id;
 RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.claim_storefront_referral(text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.claim_storefront_referral(text) TO authenticated;

CREATE FUNCTION private.referral_finance_allowed() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(public.has_staff_role(ARRAY['admin','finance']::public.staff_role[]) AND private.staff_module_allowed('finance'),false)
$$;
REVOKE ALL ON FUNCTION private.referral_finance_allowed() FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.get_staff_storefront_referrals() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT private.referral_finance_allowed() THEN RAISE EXCEPTION 'finance staff required' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('settings',(SELECT to_jsonb(s)-'id' FROM private.storefront_referral_settings s WHERE id=1),
 'claims',(SELECT coalesce(jsonb_agg(to_jsonb(q)),'[]') FROM (
 SELECT r.id,r.state,r.referrer_points,r.newcomer_points,r.minimum_usd,r.review_days,r.created_at,a.display_name AS referrer_name,b.display_name AS newcomer_name,i.document_number AS invoice_reference,
 (r.state='pending' AND i.id IS NOT NULL AND i.currency='USD' AND i.total>=r.minimum_usd AND i.amount_paid>=i.total AND i.posted_at>=r.created_at AND now()>=i.posted_at+make_interval(days=>r.review_days)
 AND NOT EXISTS(SELECT 1 FROM public.sales_invoices cn WHERE cn.return_against_id=i.id AND cn.status='posted')) AS eligible
 FROM private.storefront_referral_claims r JOIN public.customers a ON a.id=r.referrer_id JOIN public.customers b ON b.id=r.newcomer_id
 LEFT JOIN LATERAL(SELECT si.* FROM public.sales_invoices si WHERE si.customer_id=r.newcomer_id AND si.doc_type='invoice' AND si.status='posted' ORDER BY si.posted_at,si.id LIMIT 1)i ON true
 ORDER BY (r.state='pending') DESC,r.created_at DESC LIMIT 100)q));
END $$;
REVOKE ALL ON FUNCTION public.get_staff_storefront_referrals() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_staff_storefront_referrals() TO authenticated;
CREATE FUNCTION public.save_staff_storefront_referral_settings(p_enabled boolean,p_referrer_points numeric,p_newcomer_points numeric,p_minimum_usd numeric,p_review_days integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT private.referral_finance_allowed() THEN RAISE EXCEPTION 'finance staff required' USING ERRCODE='42501'; END IF;
 UPDATE private.storefront_referral_settings SET enabled=p_enabled,referrer_points=p_referrer_points,newcomer_points=p_newcomer_points,minimum_usd=p_minimum_usd,review_days=p_review_days WHERE id=1;
END $$;
REVOKE ALL ON FUNCTION public.save_staff_storefront_referral_settings(boolean,numeric,numeric,numeric,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.save_staff_storefront_referral_settings(boolean,numeric,numeric,numeric,integer) TO authenticated;
CREATE FUNCTION public.review_staff_storefront_referral(p_id uuid,p_approve boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r private.storefront_referral_claims%ROWTYPE; i public.sales_invoices%ROWTYPE; a uuid; b uuid;
BEGIN
 IF NOT private.referral_finance_allowed() THEN RAISE EXCEPTION 'finance staff required' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT r FROM private.storefront_referral_claims WHERE id=p_id FOR UPDATE;
 IF r.state<>'pending' THEN RETURN r.state; END IF;
 IF NOT coalesce(p_approve,false) THEN UPDATE private.storefront_referral_claims SET state='rejected',reviewed_at=now(),reviewed_by=auth.uid() WHERE id=r.id; RETURN 'rejected'; END IF;
 SELECT * INTO i FROM public.sales_invoices WHERE customer_id=r.newcomer_id AND doc_type='invoice' AND status='posted' ORDER BY posted_at,id LIMIT 1 FOR UPDATE;
 IF NOT FOUND OR i.currency<>'USD' OR i.total<r.minimum_usd OR i.amount_paid<i.total OR i.posted_at<r.created_at OR now()<i.posted_at+make_interval(days=>r.review_days) OR EXISTS(SELECT 1 FROM public.sales_invoices WHERE return_against_id=i.id AND status='posted') THEN RAISE EXCEPTION 'First paid qualifying invoice is not eligible'; END IF;
 IF r.referrer_points>0 THEN a:=public.earn_loyalty_points(r.referrer_id,r.referrer_points,'USD',1,'Approved referral '||r.id,NULL); END IF;
 IF r.newcomer_points>0 THEN b:=public.earn_loyalty_points(r.newcomer_id,r.newcomer_points,'USD',1,'Approved referral '||r.id,i.id); END IF;
 UPDATE private.storefront_referral_claims SET state='approved',qualifying_invoice_id=i.id,referrer_ledger_id=a,newcomer_ledger_id=b,reviewed_at=now(),reviewed_by=auth.uid() WHERE id=r.id;
 RETURN 'approved';
END $$;
REVOKE ALL ON FUNCTION public.review_staff_storefront_referral(uuid,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.review_staff_storefront_referral(uuid,boolean) TO authenticated;
NOTIFY pgrst,'reload schema';
