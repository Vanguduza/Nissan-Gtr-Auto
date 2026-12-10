import base64
import datetime as dt
import hashlib
import importlib.util
import json
import os
import stat
from types import SimpleNamespace
from unittest.mock import patch
from pathlib import Path
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[2]
SPEC=importlib.util.spec_from_file_location("worker_runner",ROOT/"infra/nissan-workers/runner.py")
M=importlib.util.module_from_spec(SPEC);SPEC.loader.exec_module(M)
NOW=dt.datetime(2026,12,8,6,30,tzinfo=dt.timezone.utc)
SMS="process-sms-outbox"
GOOD={"stub":False,"claimed":2,"sent":2,"failed":0}

def token(**changes):
    claims={"iss":M.ORIGIN+"/auth/v1","project_ref":M.PROJECT,"aud":"authenticated","role":"anon","iat":int(NOW.timestamp())-10,"exp":int(NOW.timestamp())+1000}
    claims.update(changes)
    enc=lambda b:base64.urlsafe_b64encode(b).decode().rstrip("=")
    return ".".join((enc(b'{"alg":"HS256","typ":"JWT"}'),enc(json.dumps(claims).encode()),enc(bytes(range(1,33)))))

class WorkerTests(unittest.TestCase):
    def test_identity_requires_exact_project_anon_expiry_and_pin(self):
        key=token()
        pin=hashlib.sha256(key.encode()).hexdigest()
        self.assertEqual(M.validate_key(key,pin,int(NOW.timestamp())),key)
        for update in ({"role":"service_role"},{"project_ref":"other"},{"iss":"https://other.invalid/auth/v1"},{"exp":int(NOW.timestamp())},{"iat":int(NOW.timestamp())+1}):
            bad=token(**update)
            with self.assertRaises(M.WorkerError):
                M.validate_key(bad,hashlib.sha256(bad.encode()).hexdigest(),int(NOW.timestamp()))
        with self.assertRaises(M.WorkerError):
            M.validate_key(key,"0"*64,int(NOW.timestamp()))

    def test_systemd_readonly_credentials_only_in_protected_directory(self):
        directory=Path("/run/credentials/nissan-gtr-worker@reconcile-paynow.service")
        path=directory/"fixture"
        def metadata(mode,uid=0,gid=0):
            return SimpleNamespace(st_mode=mode,st_uid=uid,st_gid=gid,st_size=10)
        file=metadata(stat.S_IFREG|0o440)
        def lstat(p):
            return {path:file,directory:metadata(stat.S_IFDIR|0o550),directory.parent:metadata(stat.S_IFDIR|0o755)}[p]
        with patch.dict(os.environ,{"CREDENTIALS_DIRECTORY":str(directory)}),patch.object(Path,"lstat",lstat),patch.object(Path,"read_text",return_value="fixture"):
            self.assertEqual(M.private_text(path),"fixture")
            for mode in (0o460,0o444,0o640):
                file.st_mode=stat.S_IFREG|mode
                with self.assertRaises(M.WorkerError):M.private_text(path)
            file.st_mode=stat.S_IFREG|0o440;file.st_gid=123
            with self.assertRaises(M.WorkerError):M.private_text(path)
            file.st_gid=0
            with patch.dict(os.environ,{"CREDENTIALS_DIRECTORY":"/tmp/other"}):
                with self.assertRaises(M.WorkerError):M.private_text(path)
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/"fixture";p.write_text("fixture");p.chmod(0o440)
            with self.assertRaises(M.WorkerError):M.private_text(p)
            p.chmod(0o600);self.assertEqual(M.private_text(p),"fixture")

    def test_half_hour_rate_worker_receipts(self):
        self.assertEqual(M.slot_key("half-hour",NOW+dt.timedelta(minutes=17)),"2026-12-08T08:30:00+02:00")
        for status in ("updated","unchanged","newer_rate_retained","source_unavailable"):
            response={"stub":False,"status":status,"updated":status=="updated","date":"2026-12-08","rate":26.5,"source":"rbz"}
            self.assertTrue(M.outcome("refresh-zig-exchange-rate",response)[1])
        with self.assertRaises(M.WorkerError):M.outcome("refresh-zig-exchange-rate",{"stub":False,"status":"updated","updated":False})

    def test_exact_schedule_slots(self):
        local=lambda y,mo,d,h,mi:dt.datetime(y,mo,d,h,mi,tzinfo=M.ZONE)
        self.assertEqual(M.slot_key("daily-06",local(2026,12,8,5,59)),"2026-12-07")
        self.assertEqual(M.slot_key("daily-06",local(2026,12,8,6,0)),"2026-12-08")
        self.assertEqual(M.slot_key("weekly",local(2026,12,7,5,59)),"2026-11-30")
        self.assertEqual(M.slot_key("monthly",local(2026,12,1,5,59)),"2026-11")
        self.assertEqual(M.slot_key("five-minutes-offset",local(2026,12,8,0,1)),"2026-12-07T23:57:00+02:00")
        self.assertEqual(M.slot_key("hourly",local(2026,12,8,8,9)),"2026-12-08T07:10:00+02:00")

    def test_static_timers_match_reviewed_jobs(self):
        base=ROOT/"infra/nissan-workers"
        self.assertEqual({x.name for x in base.glob("*.timer")},{"nissan-gtr-worker-"+job+".timer" for job in M.JOBS}|{"nissan-gtr-storefront-alerts.timer","nissan-gtr-storefront-vector.timer","nissan-gtr-storefront-retail.timer"})
        for job,(_,body,calendar,_) in M.JOBS.items():
            text=(base/("nissan-gtr-worker-"+job+".timer")).read_text()
            self.assertIn("OnCalendar="+calendar+"\n",text)
            self.assertIn("Unit=nissan-gtr-worker@"+job+".service\n",text)
            self.assertNotEqual(body.get("force"),True)
            self.assertNotEqual(body.get("skip_pdf"),True)

    def test_storefront_index_timers_and_isolated_services(self):
        base=ROOT/"infra/nissan-workers"
        for name,calendar,entry in (("vector","*-*-* *:03/5:00 Africa/Harare","storefront-assistant/scheduler.ts"),("retail","*-*-* *:01/15:00 Africa/Harare","scripts/storefront_retail_index.py")):
            stem="nissan-gtr-storefront-"+name
            timer=(base/(stem+".timer")).read_text()
            service=(base/(stem+".service")).read_text()
            self.assertIn("OnCalendar="+calendar+"\n",timer)
            self.assertIn("Unit="+stem+".service\n",timer)
            for line in ("Type=oneshot", "User=nissan-gtr-worker", "NoNewPrivileges=yes", "ProtectSystem=strict", "ProtectHome=yes"):
                self.assertIn(line+"\n",service)
            self.assertIn(entry,service)
        vector=(base/"nissan-gtr-storefront-vector.service").read_text()
        self.assertIn("StateDirectoryMode=0700",vector)
        self.assertIn("--frozen --cached-only",vector)
        retail=(base/"nissan-gtr-storefront-retail.service").read_text()
        self.assertIn("LoadCredential=meili-retail-index-key:",retail)
        self.assertNotIn("MEILI_MASTER_KEY",retail)

    def test_storefront_sweep_targets_only_gtr_prod(self):
        base=ROOT/"infra/nissan-workers"
        timer=(base/"nissan-gtr-storefront-alerts.timer").read_text()
        service=(base/"nissan-gtr-storefront-alerts.service").read_text()
        self.assertIn("OnCalendar=*-*-* *:00/15:00 Africa/Harare",timer)
        self.assertIn("Unit=nissan-gtr-storefront-alerts.service",timer)
        self.assertIn('ExecStart=/usr/bin/docker exec supabase-db psql -U postgres -d gtr_prod -X -v ON_ERROR_STOP=1 -At -c "SELECT private.sweep_storefront_customer_alerts()"',service)
        self.assertNotIn("LoadCredential",service)
        self.assertNotIn("http",service)

    def test_success_and_same_slot_no_duplicate(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);called=[]
            def transport(job):
                called.append(job)
                return GOOD
            result=M.run_once(SMS,root,NOW,transport)
            self.assertEqual(result["status"],"response_received")
            result=M.run_once(SMS,root,NOW+dt.timedelta(seconds=15),transport)
            self.assertEqual(result["status"],"already_recorded")
            self.assertEqual(called,[SMS])
            with self.assertRaises(M.WorkerError):
                M.run_once(SMS,root,NOW-dt.timedelta(minutes=10),transport)
            self.assertEqual(called,[SMS])

    def test_transport_uncertainty_blocks_new_calls_until_reconciled(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);calls=[]
            def broken(job):
                calls.append(job);raise TimeoutError()
            with self.assertRaises(M.WorkerError): M.run_once(SMS,root,NOW,broken)
            state=json.loads((root/(SMS+".json")).read_text())
            self.assertEqual(state["status"],"uncertain")
            with self.assertRaises(M.WorkerError):
                M.run_once(SMS,root,NOW+dt.timedelta(minutes=5),broken)
            self.assertEqual(calls,[SMS])
            with self.assertRaises(M.WorkerError):M.reconcile(SMS,root,"wrong-slot","fixture-receipt")
            with self.assertRaises(M.WorkerError):M.reconcile(SMS,root,state["slot"],"")
            M.reconcile(SMS,root,state["slot"],"fixture-receipt")
            self.assertEqual(M.run_once(SMS,root,NOW,broken)["status"],"already_recorded")
            self.assertEqual(M.run_once(SMS,root,NOW+dt.timedelta(minutes=5),lambda _:GOOD)["status"],"response_received")

    def test_partial_provider_failure_is_not_success(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            with self.assertRaises(M.WorkerError):
                M.run_once(SMS,root,NOW,lambda _:{"stub":False,"claimed":2,"sent":1,"failed":1})
            self.assertEqual(json.loads((root/(SMS+".json")).read_text())["status"],"partial")

    def test_committed_outbox_dispositions_allow_next_slot(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            receipt={"stub":False,"claimed":3,"sent":1,"failed":2,"rejected":1,"uncertain":1}
            result=M.run_once(SMS,root,NOW,lambda _:receipt)
            self.assertEqual(result["status"],"response_received")
            self.assertEqual(result["summary"]["uncertain"],1)
            self.assertEqual(result["summary"]["sent"],1)
            result=M.run_once(SMS,root,NOW+dt.timedelta(minutes=5),lambda _:GOOD)
            self.assertEqual(result["status"],"response_received")
        for invalid in ({"stub":False,"claimed":1,"sent":0,"failed":1,"rejected":0,"uncertain":0},
                        {"stub":False,"claimed":1,"sent":0,"failed":1,"rejected":1}):
            with self.assertRaises(M.WorkerError):M.outcome(SMS,invalid)

    def test_stub_and_malformed_receipts_not_success(self):
        for receipt in ({"stub":True}, {"stub":False,"claimed":3,"sent":2,"failed":0}, {"error":"failure"}, {"stub":False,"claimed":True,"sent":1,"failed":0}):
            with self.assertRaises(M.WorkerError): M.outcome(SMS,receipt)

    def test_receipts_include_pdf_and_channel_outcomes(self):
        job="process-customer-receipts"
        summary,ok=M.outcome(job,{"stub":False,"pdfs":[{}],"channels":{"processed":1,"sent":1,"failed":0,"stubbed":0}})
        self.assertTrue(ok);self.assertEqual(summary["pdfs"],1)
        self.assertFalse(M.outcome(job,{"stub":False,"pdfs":[],"pdf_errors":[{}],"channels":{"processed":0,"sent":0,"failed":0,"stubbed":0}})[1])
        with self.assertRaises(M.WorkerError):M.outcome(job,{"stub":False,"pdfs":[],"channels":None})

    def test_payroll_nested_failure_not_accepted(self):
        job="process-payroll-schedules"
        self.assertTrue(M.outcome(job,{"ok":True,"due":{"results":[]},"pdf_uploads":[]})[1])
        self.assertFalse(M.outcome(job,{"ok":True,"due":{"results":[{"ok":False}]},"pdf_uploads":[]})[1])
        self.assertFalse(M.outcome(job,{"ok":True,"due":{"results":[{"ok":True}]},"pdf_uploads":[{"ok":False}]})[1])

    def test_report_and_promo_require_business_outcome(self):
        job="process-ai-reports-daily"
        self.assertTrue(M.outcome(job,{"cadence":"daily","force":False,"processed":1,"results":[{"status":"succeeded"}]})[1])
        self.assertFalse(M.outcome(job,{"cadence":"daily","force":False,"processed":1,"results":[{"status":"partial"}]})[1])
        self.assertTrue(M.outcome("process-crm-promos-daily",{"status":"skipped","reason":"inactive"})[1])
        self.assertFalse(M.outcome("process-crm-promos-daily",{"status":"partial","sent":1,"failed":1})[1])

if __name__=="__main__":unittest.main()

