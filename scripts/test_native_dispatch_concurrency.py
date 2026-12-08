#!/usr/bin/env python3
"""Two-session delivery acceptance on the disposable GitHub Actions local DB.
Never run against a remote database or a persistent application installation.
The runner destroys its local Supabase stack after this test.
"""
from __future__ import annotations
import json
import os
from pathlib import Path
import re
import selectors
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
DRIVER = "d0000000-0000-4000-8000-000000000071"
CUSTOMER = "c0000000-0000-4000-8000-0000000000a1"
ADMIN = "a0000000-0000-4000-8000-000000000001"
DOCKER = ["docker", "--host=unix:///var/run/docker.sock"]

def require(condition, message):
    if not condition:
        raise RuntimeError(message)

def main():
    require(os.environ.get("GITHUB_ACTIONS") == "true" and os.environ.get("CI") == "true",
            "Disposable GitHub Actions runner required")
    require(len(sys.argv) == 2 and sys.argv[1] == "supabase_db_bicyjghgdnzlnjqxzoud",
            "Exact local CI database container required")
    # Keep the process argument fixed independently of caller-supplied input.
    cmd = DOCKER + ["exec", "-i", "supabase_db_bicyjghgdnzlnjqxzoud", "psql", "-X", "-qAt", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"]
    def sql(source):
        result = subprocess.run(cmd, input=source, text=True, capture_output=True, timeout=40)
        if result.returncode:
            raise RuntimeError("Local fixture SQL failed: "+result.stderr[-1200:])
        return result.stdout.strip()
    def actor(role, uid):
        require(role in ("authenticated", "service_role"), "Unexpected fixture role")
        return f"SET LOCAL ROLE {role}; SET LOCAL request.jwt.claim.role='{role}'; SET LOCAL request.jwt.claim.sub='{uid}';"
    def call(role, uid, expression):
        return sql(f"BEGIN; {actor(role,uid)} SELECT {expression}; COMMIT;")
    require(sql("SELECT current_setting('server_version_num')::int/10000;") == "17", "Expected PostgreSQL 17")
    require(sql("SELECT count(*) FROM public.profiles WHERE id='"+ADMIN+"' AND NOT must_change_password;") == "1", "Local seed administrator absent")
    require(sql("SELECT count(*) FROM public.profiles WHERE id='"+DRIVER+"';") == "0", "Fixture already exists")
    require(sql("SELECT count(*) FROM private.delivery_dispatch_requests;") == "0", "Nonempty dispatch queue")

    # Reuse canonical customer checkout -> verified settlement -> pick -> job
    # smoke. Only this throwaway runner commits fixture data.
    setup = (ROOT/"supabase/tests/dispatch_auto_assign_notify_smoke.sql").read_text()
    setup = setup.replace("public._test_", "pg_temp._test_")
    sql("BEGIN;\n"+setup+"\nCOMMIT;")
    setup2 = f"""
BEGIN;
SET LOCAL request.jwt.claim.role='authenticated';
SET LOCAL request.jwt.claim.sub='{ADMIN}';
INSERT INTO auth.users (instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,
 raw_app_meta_data,raw_user_meta_data,created_at,updated_at,confirmation_token,recovery_token,email_change_token_new,email_change)
VALUES ('00000000-0000-0000-0000-000000000000','{DRIVER}','authenticated','authenticated',
 'native-dispatch-fixture@gtr.local','',now(),'{{"provider":"email"}}','{{}}',now(),now(),'','','','');
INSERT INTO public.profiles(id,full_name,is_staff) VALUES ('{DRIVER}','Native fixture driver',false)
 ON CONFLICT (id) DO UPDATE SET full_name=EXCLUDED.full_name;
INSERT INTO public.staff_roles(user_id,role) VALUES ('{DRIVER}','driver') ON CONFLICT DO NOTHING;
INSERT INTO public.driver_presence(user_id,status,capacity,last_seen_at) VALUES ('{DRIVER}','offline',1,now())
 ON CONFLICT (user_id) DO UPDATE SET capacity=1,status='offline';
DO $fixture$
DECLARE dn uuid; a uuid; b uuid;
BEGIN
 SELECT DISTINCT j.delivery_note_id INTO STRICT dn
 FROM public.delivery_jobs j JOIN public.delivery_notes d ON d.id=j.delivery_note_id
 JOIN public.sales_invoice_lines l ON l.invoice_id=d.sales_invoice_id
 JOIN public.stock_items s ON s.id=l.stock_item_id
 WHERE s.oem_part_number='P-ONLINE-PREP-001';
 a:=public.create_delivery_job(dn,NULL,NULL,'native-dispatch-capacity-a');
 b:=public.create_delivery_job(dn,NULL,NULL,'native-dispatch-capacity-b');
END $fixture$;
UPDATE public.driver_presence SET status='available',last_seen_at=clock_timestamp() WHERE user_id='{DRIVER}';
COMMIT;
SELECT id FROM public.delivery_jobs WHERE notes IN ('native-dispatch-capacity-a','native-dispatch-capacity-b') ORDER BY notes;
"""
    jobs=sql(setup2).splitlines()
    require(len(jobs)==2 and all(re.fullmatch(r"[0-9a-f-]{36}",x) for x in jobs), "Expected two fixture jobs")
    runs=["00000000-0000-4000-8000-000000000071","00000000-0000-4000-8000-000000000072"]
    offers=["00000000-0000-4000-8000-000000000081","00000000-0000-4000-8000-000000000082"]
    for j,r,o in zip(jobs,runs,offers):
        result=json.loads(call("service_role",ADMIN,f"public.gtr_dispatch_begin('{j}','{r}')"))
        require(result["state"]=="ready","Cannot claim fixture job: "+str(result["state"]))
        result=json.loads(call("service_role",ADMIN,f"public.gtr_dispatch_offer('{j}','{r}','{o}','{DRIVER}',300)"))
        require(result["state"]=="pending","Cannot create fixture offer")
    require(call("authenticated",DRIVER,"count(*) FROM public.gtr_list_my_delivery_offers()")=="2","Driver cannot see both offers")
    # A customer role is real, not just a synthetic JWT claim executed as postgres.
    denied=subprocess.run(cmd,input=f"BEGIN; {actor('authenticated',CUSTOMER)} SELECT public.gtr_respond_delivery_offer('{offers[0]}','accept'); COMMIT;",text=True,capture_output=True,timeout=20)
    require(denied.returncode!=0 and "driver role required" in denied.stderr,"Customer response not denied")
    print("PASS native authenticated role isolation",flush=True)

    # Keep session A's successful assignment uncommitted. Session B must wait
    # on the driver presence lock, then recheck capacity after A commits.
    # No assumption based solely on sleep duration: inspect the server's blocker.
    a=subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,bufsize=1)
    b=None
    try:
        a.stdin.write(f"BEGIN; {actor('authenticated',DRIVER)} SET LOCAL application_name='gtr-native-accept-a'; SELECT public.gtr_respond_delivery_offer('{offers[0]}','accept');\n")
        a.stdin.flush()
        with selectors.DefaultSelector() as selector:
            selector.register(a.stdout,selectors.EVENT_READ)
            require(bool(selector.select(timeout=15)),"First acceptance did not return")
            first=json.loads(a.stdout.readline())
        require(first["state"]=="accept" and first["assignee_driver_id"]==DRIVER,"First acceptance failed")
        b=subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        b.stdin.write(f"BEGIN; {actor('authenticated',DRIVER)} SET LOCAL application_name='gtr-native-accept-b'; SET LOCAL statement_timeout='30s'; SELECT public.gtr_respond_delivery_offer('{offers[1]}','accept'); COMMIT;\n")
        b.stdin.close()
        b.stdin=None
        deadline=time.monotonic()+12
        blocked=False
        while time.monotonic()<deadline:
            if b.poll() is not None: break
            blocked=sql("""SELECT EXISTS(
               SELECT FROM pg_stat_activity b JOIN pg_stat_activity a ON a.pid=ANY(pg_blocking_pids(b.pid))
               WHERE b.application_name='gtr-native-accept-b' AND a.application_name='gtr-native-accept-a');""")=="t"
            if blocked: break
            time.sleep(0.15)
        require(blocked,"Second session was not observed waiting for first acceptance")
        a.stdin.write("COMMIT;\n\\q\n")
        a.stdin.close(); a.stdin=None
        a.communicate(timeout=10)
        require(a.returncode==0,"First acceptance transaction did not commit")
        out,err=b.communicate(timeout=35)
        require(b.returncode==0,"Second acceptance transaction failed: "+err[-500:])
        second=json.loads(out.strip())
        require(second["state"]=="reject" and second["assignee_driver_id"] is None,"Driver capacity was exceeded")
        require(sql(f"SELECT count(*) FROM public.delivery_jobs WHERE id IN ('{jobs[0]}','{jobs[1]}') AND assignee_user_id='{DRIVER}';")=="1","Unexpected assignment count")
        print("PASS observed native lock serialization and capacity enforcement",flush=True)
    finally:
        for proc in (a,b):
            if proc is not None and proc.poll() is None:
                proc.kill(); proc.communicate(timeout=5)
    repeat=json.loads(call("authenticated",DRIVER,f"public.gtr_respond_delivery_offer('{offers[0]}','accept')"))
    require(repeat["state"]=="accept" and repeat["assignee_driver_id"]==DRIVER,"Acceptance replay failed")
    reject=json.loads(call("authenticated",DRIVER,f"public.gtr_respond_delivery_offer('{offers[1]}','accept')"))
    require(reject["state"]=="reject","Rejection replay changed")
    print("PASS persistent terminal decision idempotence",flush=True)
    finished=json.loads(call("service_role",ADMIN,f"public.gtr_dispatch_finish('{jobs[1]}','{runs[1]}')"))
    require(finished["state"]=="queued","Rejected fixture did not remain queued")
    chosen=json.loads(call("authenticated",ADMIN,f"public.gtr_dispatch_request_with_options('{jobs[1]}','{DRIVER}',90)"))
    require(chosen["state"]=="queued" and chosen["options_match"] is True,"Preferred request not persisted")
    original=chosen["request_id"]
    conflict=json.loads(call("service_role",ADMIN,f"public.gtr_dispatch_request_with_options('{jobs[1]}',NULL,30)"))
    require(conflict["request_id"]==original and conflict["options_match"] is False and conflict["preferred_driver_id"]==DRIVER and conflict["offer_timeout_seconds"]==90,"Existing request options were overwritten")
    pending=json.loads(call("service_role",ADMIN,f"jsonb_agg(to_jsonb(r)) FROM public.gtr_dispatch_pending_requests_v2(20) r WHERE r.job_id='{jobs[1]}'"))
    require(len(pending)==1 and pending[0]["request_id"]==original and pending[0]["preferred_driver_id"]==DRIVER and pending[0]["offer_timeout_seconds"]==90,"Worker received wrong persisted options")
    require(call("authenticated",ADMIN,f"public.gtr_dispatch_request('{jobs[1]}')")==original,"Legacy request no longer idempotent")
    denied=subprocess.run(cmd,input=f"BEGIN; {actor('authenticated',CUSTOMER)} SELECT public.gtr_dispatch_request_with_options('{jobs[1]}',NULL,30); COMMIT;",text=True,capture_output=True,timeout=20)
    require(denied.returncode!=0 and "role required" in denied.stderr,"Unauthorized user requested dispatch")
    print("PASS native preferred courier and timeout persistence, option conflict and legacy API",flush=True)
    print(json.dumps({"passed":4,"engine":"native PostgreSQL 17","fixture":"disposable CI Supabase","live_production":False}),flush=True)

if __name__ == "__main__":
    main()

