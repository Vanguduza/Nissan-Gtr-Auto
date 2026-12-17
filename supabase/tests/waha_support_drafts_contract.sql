-- Independent review-draft contract. Runs in a disposable inbox database.
BEGIN;
INSERT INTO private.gtr_waha_account_binding(session,account_id,generation,enabled) VALUES ('draft-fixture','111@c.us',1,true),('draft-fixture','111@c.us',2,false);
DO $$ BEGIN
 IF has_function_privilege('anon','public.next_gtr_waha_support_event(text,text,bigint)','EXECUTE') OR has_function_privilege('authenticated','public.store_gtr_waha_support_draft(text,text,bigint,text,text,text,bigint,uuid[])','EXECUTE') THEN RAISE EXCEPTION 'Untrusted draft RPC privilege'; END IF;
 IF has_table_privilege('authenticated','private.gtr_waha_support_drafts','SELECT') OR has_table_privilege('service_role','private.gtr_waha_support_drafts','INSERT') OR has_table_privilege('service_role','private.gtr_waha_support_drafts','UPDATE') THEN RAISE EXCEPTION 'Unexpected draft privileges'; END IF;
END $$;
SET LOCAL ROLE service_role;
SET LOCAL request.jwt.claim.role = 'service_role';
DO $$ DECLARE v jsonb; BEGIN
 IF public.next_gtr_waha_support_event('draft-fixture','111@c.us',1) IS NOT NULL THEN RAISE EXCEPTION 'Unexpected event'; END IF;
 IF public.ingest_gtr_waha_event('draft-fixture','111@c.us',1,'{"kind":"inbound","key":"draft-fixture:example","messageId":"example","sender":"123@lid","text":"help"}') IS DISTINCT FROM 'stored' THEN RAISE EXCEPTION 'Inbox fixture failed'; END IF;
 IF public.next_gtr_waha_support_event('draft-fixture','111@c.us',2) IS NOT NULL THEN RAISE EXCEPTION 'Inactive generation returned event'; END IF;
 v:=public.next_gtr_waha_support_event('draft-fixture','111@c.us',1);
 IF v->>'key' IS DISTINCT FROM 'draft-fixture:example' OR v->>'ownershipVersion' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'Wrong event'; END IF;
 IF public.store_gtr_waha_support_draft('draft-fixture','111@c.us',1,'draft-fixture:example','catalog','Unsupported part',1,ARRAY['00000000-0000-4000-8000-000000000052'::uuid]) IS DISTINCT FROM 'stale_evidence' THEN RAISE EXCEPTION 'Quarantined evidence accepted'; END IF;
 IF public.store_gtr_waha_support_draft('draft-fixture','111@c.us',1,'draft-fixture:example','catalog','Missing source',1) IS DISTINCT FROM 'invalid' THEN RAISE EXCEPTION 'Unsupported catalogue evidence accepted'; END IF;
 IF public.store_gtr_waha_support_draft('draft-fixture','111@c.us',1,'draft-fixture:example','help','Synthetic help draft',1) IS DISTINCT FROM 'stored' THEN RAISE EXCEPTION 'Draft not stored'; END IF;
 IF public.store_gtr_waha_support_draft('draft-fixture','111@c.us',1,'draft-fixture:example','help','Synthetic help draft',1) IS DISTINCT FROM 'duplicate' THEN RAISE EXCEPTION 'Replay not deduplicated'; END IF;
 IF public.store_gtr_waha_support_draft('draft-fixture','111@c.us',1,'draft-fixture:example','help','Different draft',1) IS DISTINCT FROM 'conflict' THEN RAISE EXCEPTION 'Conflicting draft accepted'; END IF;
 IF public.next_gtr_waha_support_event('draft-fixture','111@c.us',1) IS NOT NULL THEN RAISE EXCEPTION 'Drafted event repeated'; END IF;
 IF public.ingest_gtr_waha_event('draft-fixture','111@c.us',1,'{"kind":"hold","key":"draft-fixture:hold"}') IS DISTINCT FROM 'stored' THEN RAISE EXCEPTION 'Hold fixture failed'; END IF;
 IF public.store_gtr_waha_support_draft('draft-fixture','111@c.us',1,'draft-fixture:example','help','Synthetic help draft',1) IS DISTINCT FROM 'inactive' THEN RAISE EXCEPTION 'Held account accepted draft'; END IF;
END $$;
RESET ROLE;
ROLLBACK;
