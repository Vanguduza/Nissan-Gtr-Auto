#!/usr/bin/env python3
"""Native scheduler client for the existing Nissan Edge worker contracts.

The live worker and database are the authorities. This client records a bounded
receipt, never invents delivery success, and never repeats an uncertain call.
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import urllib.error
import urllib.request
from zoneinfo import ZoneInfo

ORIGIN = "https://api.nissangtrauto.co.zw"
PROJECT = "53d39b5d-bf19-4cf1-9a5b-0904192d90d1"
ZONE = ZoneInfo("Africa/Harare")
MAX_RESPONSE = 1024 * 1024
JOBS = {
    "refresh-zig-exchange-rate": ("refresh-zig-exchange-rate", {}, "*-*-* *:00/30:00 Africa/Harare", "half-hour"),
    "reconcile-paynow": ("paynow-webhook", {"reconcile":True}, "*-*-* *:00/5:00 Africa/Harare", "five-minutes"),
    "process-sms-outbox": ("process-sms-outbox", {"limit":50}, "*-*-* *:00/5:00 Africa/Harare", "five-minutes"),
    "process-customer-receipts": ("process-customer-receipts", {"limit":50}, "*-*-* *:02/5:00 Africa/Harare", "five-minutes-offset"),
    "process-waha-support-drafts": ("process-waha-support-drafts", {}, "*-*-* *:*:15 Africa/Harare", "one-minute"),
    "process-waha-support-replies": ("process-waha-support-replies", {}, "*-*-* *:*:45 Africa/Harare", "one-minute"),
    "process-payroll-schedules": ("process-payroll-schedules", {"skip_pdf":False}, "*-*-* *:10:00 Africa/Harare", "hourly"),
    "process-ai-reports-daily": ("process-ai-reports", {"cadence":"daily","force":False}, "*-*-* 06:00:00 Africa/Harare", "daily-06"),
    "process-ai-reports-weekly": ("process-ai-reports", {"cadence":"weekly","force":False}, "Mon *-*-* 06:00:00 Africa/Harare", "weekly"),
    "process-ai-reports-monthly": ("process-ai-reports", {"cadence":"monthly","force":False}, "*-*-01 06:00:00 Africa/Harare", "monthly"),
    "process-crm-promos-daily": ("process-crm-promos", {"limit":25,"force":False}, "*-*-* 07:00:00 Africa/Harare", "daily-07"),
}

class WorkerError(RuntimeError):
    pass

class Rejected(WorkerError):
    """A request was definitively rejected by gateway authentication."""

def require(condition, message):
    if not condition:
        raise WorkerError(message)

def decode(segment):
    require(isinstance(segment,str) and bool(re.fullmatch(r"[A-Za-z0-9_-]+",segment)), "Invalid gateway JWT")
    return base64.urlsafe_b64decode(segment+"="*((4-len(segment)%4)%4))

def validate_key(key, fingerprint, now):
    try:
        require(len(key)<=16384 and bool(re.fullmatch(r"[a-f0-9]{64}",fingerprint)), "Invalid gateway key identity")
        require(hashlib.sha256(key.encode()).hexdigest()==fingerprint,"Gateway key fingerprint mismatch")
        h,p,s=key.split(".")
        header=json.loads(decode(h)); claims=json.loads(decode(p)); signature=decode(s)
        require(len(signature)==32 and any(signature), "Fixture or malformed gateway signature")
        require(header.get("alg")=="HS256" and header.get("typ")=="JWT" and claims.get("role")=="anon",
                "Only the project public anon JWT is accepted")
        require(claims.get("iss")==ORIGIN+"/auth/v1" and claims.get("project_ref")==PROJECT and claims.get("aud")=="authenticated",
                "Wrong gateway project")
        issued,expires=claims.get("iat"),claims.get("exp")
        require(type(issued) is int and type(expires) is int and issued<=now<expires and issued<expires,"Expired or invalid gateway JWT")
    except (ValueError,TypeError,AttributeError,WorkerError) as error:
        raise WorkerError("Gateway credential failed project identity validation") from None
    # Actual JWT signature and permissions are verified by the gateway.
    return key

def systemd_readonly_credential(path, info):
    # systemd 255 may grant the service account a read ACL on a root:root
    # credential, reporting mode 0440 inside a root-owned 0550 directory.
    # Accept that format only in the systemd-managed credential directory.
    directory=path.parent
    if (str(directory)!=os.environ.get("CREDENTIALS_DIRECTORY") or
            directory.parent!=Path("/run/credentials") or
            info.st_uid!=0 or info.st_gid!=0 or stat.S_IMODE(info.st_mode)!=0o440):
        return False
    parent=directory.lstat(); root=directory.parent.lstat()
    return (stat.S_ISDIR(parent.st_mode) and parent.st_uid==0 and parent.st_gid==0 and
            stat.S_IMODE(parent.st_mode)==0o550 and stat.S_ISDIR(root.st_mode) and
            root.st_uid==0 and not root.st_mode & 0o022)

def private_text(path, *, public=False):
    info=path.lstat()
    ordinary=info.st_uid in (0,os.geteuid()) and not info.st_mode & (0o022 if public else 0o077)
    require(stat.S_ISREG(info.st_mode) and (ordinary or systemd_readonly_credential(path,info)),
            "Invalid credential file ownership or permissions")
    require(0<info.st_size<=16384,"Invalid credential file size")
    return path.read_text(encoding="utf-8").strip()

def slot_key(kind, instant):
    local=instant.astimezone(ZONE)
    if kind=="one-minute":
        return local.replace(second=0,microsecond=0).isoformat()
    if kind=="half-hour":
        return local.replace(minute=local.minute//30*30,second=0,microsecond=0).isoformat()
    if kind in ("five-minutes","five-minutes-offset"):
        offset=2 if kind.endswith("offset") else 0
        shifted=local-dt.timedelta(minutes=offset)
        start=shifted.replace(minute=shifted.minute//5*5,second=0,microsecond=0)+dt.timedelta(minutes=offset)
        return start.isoformat()
    if kind=="hourly":
        return (local-dt.timedelta(minutes=10)).replace(minute=10,second=0,microsecond=0).isoformat()
    # Source schedules use local Harare 06:00/07:00; systemd calls only at
    # those scheduled times. Use the calendar period for repeat protection.
    if kind.startswith("daily-"):
        return (local-dt.timedelta(hours=int(kind[-2:]))).date().isoformat()
    if kind=="weekly":
        shifted=local-dt.timedelta(hours=6)
        return (shifted.date()-dt.timedelta(days=shifted.weekday())).isoformat()
    if kind=="monthly":
        return (local-dt.timedelta(hours=6)).strftime("%Y-%m")
    raise WorkerError("Unknown schedule cadence")

def count(value):
    require(type(value) is int and value>=0,"Invalid worker count")
    return value

def outcome(job, response):
    require(isinstance(response,dict) and not response.get("error") and response.get("stub") is not True,
            "Worker error or stub response")
    if job=="process-waha-support-drafts":
        status=response.get("status")
        require(status in ("empty","stored","duplicate","held"),"Invalid WhatsApp draft receipt")
        return {"status":status},True
    if job=="process-waha-support-replies":
        status=response.get("status")
        require(status in ("empty","hold","submitted","uncertain"),"Invalid WhatsApp reply receipt")
        return {"status":status},status!="uncertain"
    if job=="refresh-zig-exchange-rate":
        status=response.get("status"); updated=response.get("updated")
        require(response.get("stub") is False and status in ("updated","unchanged","newer_rate_retained","source_unavailable") and type(updated) is bool and updated==(status=="updated"),"Invalid FX refresh receipt")
        summary={"status":status,"updated":updated}
        if status!="source_unavailable":
            require(isinstance(response.get("date"),str) and bool(re.fullmatch(r"\d{4}-\d{2}-\d{2}",response["date"])) and type(response.get("rate")) in (int,float) and response["rate"]>0,"Missing official FX quote")
            require(response.get("source") in ("rbz","idbz"),"Missing FX source provenance")
            summary.update(date=response["date"],rate=response["rate"],source=response["source"])
        return summary,True
    if job=="reconcile-paynow":
        require(response.get("stub") is False,"Missing real Paynow recovery receipt")
        checked,resolved,pending,failed,review=(count(response.get(k)) for k in ("checked","resolved","pending","failed","review"))
        require(checked==resolved+pending+failed+review,"Paynow recovery count mismatch")
        return {"checked":checked,"resolved":resolved,"pending":pending,"failed":failed,"review":review},True
    if job=="process-sms-outbox":
        require(response.get("stub") is False,"Missing real-channel receipt")
        claimed,sent,failed=(count(response.get(k)) for k in ("claimed","sent","failed"))
        require(claimed==sent+failed,"Outbox count mismatch")
        summary={"claimed":claimed,"sent":sent,"failed":failed}
        # New worker contract: every row has a committed disposition. A
        # quarantined row is not an unknown batch outcome or a delivered SMS.
        if "rejected" in response or "uncertain" in response:
            rejected,uncertain=(count(response.get(k)) for k in ("rejected","uncertain"))
            require(failed==rejected+uncertain,"Outbox disposition count mismatch")
            summary.update(rejected=rejected,uncertain=uncertain)
            return summary,True
        # Older receipts cannot distinguish partial from uncertain effects.
        return summary,failed==0
    if job=="process-customer-receipts":
        require(response.get("stub") is False and isinstance(response.get("channels"),dict),"Channel drain not confirmed")
        channels=response["channels"]
        processed,sent,failed,stubbed=(count(channels.get(k)) for k in ("processed","sent","failed","stubbed"))
        require(processed==sent+failed and stubbed==0,"Receipt channel count mismatch or stub")
        pdfs=response.get("pdfs"); errors=response.get("pdf_errors") or []
        require(isinstance(pdfs,list) and isinstance(errors,list),"Invalid receipt PDF results")
        summary={"processed":processed,"sent":sent,"failed":failed,"pdfs":len(pdfs),"pdf_errors":len(errors)}
        if "rejected" in channels or "uncertain" in channels:
            rejected,uncertain=(count(channels.get(k)) for k in ("rejected","uncertain"))
            available=response.get("available_channels")
            require(failed==rejected+uncertain and isinstance(available,dict) and set(available)=={"sms","email","whatsapp"} and all(type(v) is bool for v in available.values()),"Receipt disposition or channel mismatch")
            summary.update(rejected=rejected,uncertain=uncertain,available_channels=available)
            # A confirmed disposition is not a delivered message. PDF errors
            # are safe to retry; quarantined provider effects are not.
            return summary,True
        return summary,failed==0 and not errors
    if job=="process-payroll-schedules":
        require(response.get("ok") is True and isinstance(response.get("due"),dict),"Missing payroll receipt")
        results=response["due"].get("results")
        uploads=response.get("pdf_uploads")
        require(isinstance(results,list) and isinstance(uploads,list),"Invalid payroll results")
        failed=sum(not isinstance(r,dict) or r.get("ok") is not True for r in results)
        pdf_failed=sum(not isinstance(r,dict) or r.get("ok") is not True for r in uploads)
        return {"processed":len(results),"failed":failed,"pdf_uploads":len(uploads),"pdf_failed":pdf_failed},failed==0 and pdf_failed==0
    if job.startswith("process-ai-reports-"):
        require(response.get("cadence")==JOBS[job][1]["cadence"] and response.get("force") is False,"Incorrect report cadence")
        results=response.get("results")
        require(isinstance(results,list) and count(response.get("processed"))==len(results),"Invalid report results")
        failed=sum(not isinstance(r,dict) or r.get("status")!="succeeded" or bool(r.get("error")) for r in results)
        return {"processed":len(results),"failed_or_partial":failed},failed==0
    if job=="process-crm-promos-daily":
        status=response.get("status")
        require(status in ("succeeded","partial","failed","skipped"),"Invalid promo status")
        if status=="skipped":
            require(response.get("reason")=="inactive" or response.get("candidates")==0,"Unexplained skipped promo run")
            return {"status":status},True
        failed=count(response.get("failed"));sent=count(response.get("sent"))
        return {"status":status,"sent":sent,"failed":failed},status=="succeeded" and failed==0
    raise WorkerError("Unknown worker")

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise WorkerError("Unexpected gateway redirect")

def invoke(job,key,secret):
    endpoint,body,_,_=JOBS[job]
    request=urllib.request.Request(ORIGIN+"/functions/v1/"+endpoint,
        data=json.dumps(body,separators=(",",":")).encode(),
        headers={"Authorization":"Bearer "+key,"apikey":key,"x-worker-secret":secret,
                 "Content-Type":"application/json","Accept":"application/json"},method="POST")
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
    try:
        with opener.open(request,timeout=180) as response:
            require(response.status==200,"Unexpected gateway status")
            raw=response.read(MAX_RESPONSE+1)
            require(len(raw)<=MAX_RESPONSE,"Worker receipt exceeded size bound")
            return json.loads(raw)
    except urllib.error.HTTPError as error:
        if error.code in (401,403):
            raise Rejected("Gateway authentication rejected request") from None
        raise WorkerError("Worker returned HTTP failure; outcome requires reconciliation") from None
    except (urllib.error.URLError,TimeoutError,OSError,ValueError):
        raise WorkerError("Worker response unavailable; outcome requires reconciliation") from None

def write_state(path,state):
    temp=path.with_suffix(".tmp")
    # State directory is private to the dedicated systemd service account.
    with temp.open("w",encoding="utf-8") as f:
        os.fchmod(f.fileno(),0o600)
        json.dump(state,f,sort_keys=True);f.write("\n")
        f.flush();os.fsync(f.fileno())
    os.replace(temp,path)
    descriptor=os.open(path.parent,os.O_DIRECTORY)
    try: os.fsync(descriptor)
    finally: os.close(descriptor)

EVENT_JOBS = frozenset(("process-sms-outbox", "process-customer-receipts"))

def run_once(job,root,instant,transport,*,event=False):
    require(job in JOBS,"Unknown worker")
    require(root.is_dir(),"Missing scheduler state directory")
    require(not event or job in EVENT_JOBS,"Unsupported event worker")
    slot=instant.astimezone(ZONE).isoformat() if event else slot_key(JOBS[job][3],instant)
    path=root/(job+".json")
    with (root/(job+".lock")).open("a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        previous=json.loads(path.read_text()) if path.exists() else None
        if previous:
            require(previous.get("job")==job and previous.get("status") in ("response_received","reconciled"),
                    "Prior worker outcome requires explicit database/provider reconciliation")
            require(isinstance(previous.get("slot"),str),"Invalid previous slot")
            if previous["slot"]==slot:
                return {"job":job,"slot":slot,"status":"already_recorded"}
            if not event and previous.get("trigger")=="event":
                prior=dt.datetime.fromisoformat(previous["slot"])
                require(instant>=prior,"Scheduler clock moved backwards")
                if slot_key(JOBS[job][3],prior)==slot:
                    return {"job":job,"slot":slot,"status":"already_recorded"}
            require(slot>previous["slot"],"Scheduler clock moved backwards")
        state={"job":job,"slot":slot,"status":"in_flight","started_at":instant.isoformat()}
        if event: state["trigger"]="event"
        write_state(path,state)
        try:
            response=transport(job)
            summary,ok=outcome(job,response)
            state["summary"]=summary
            state["status"]="response_received" if ok else "partial"
        except Rejected:
            state["status"]="rejected"
        except Exception:
            # Never retain raw provider payloads or retry an unknown effect.
            state["status"]="uncertain"
        state["finished_at"]=dt.datetime.now(dt.timezone.utc).isoformat()
        write_state(path,state)
        require(state["status"]=="response_received","Worker outcome not fully confirmed: "+state["status"])
        return state

def reconcile(job,root,expected_slot,evidence):
    require(job in JOBS,"Unknown worker")
    require(isinstance(evidence,str) and bool(re.fullmatch(r"[A-Za-z0-9_.:-]{8,128}",evidence)), "A nonsecret reconciliation evidence ID is required")
    path=root/(job+".json")
    with (root/(job+".lock")).open("a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        previous=json.loads(path.read_text())
        require(previous.get("job")==job and previous.get("slot")==expected_slot and previous.get("status") in ("in_flight","uncertain","partial","rejected"),
                "Exact unresolved receipt required")
        previous["reconciled_status"]=previous["status"]
        previous["status"]="reconciled"
        previous["reconciliation_evidence"]=evidence
        previous["reconciled_at"]=dt.datetime.now(dt.timezone.utc).isoformat()
        write_state(path,previous)
        return previous

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("job",choices=sorted(JOBS))
    parser.add_argument("--reconciled-slot",help="Record a separately verified outcome; never resends that slot")
    parser.add_argument("--evidence",help="Nonsecret identifier of the independent database/provider reconciliation")
    args=parser.parse_args()
    root=Path(os.environ.get("STATE_DIRECTORY","/var/lib/nissan-gtr-worker"))
    os.umask(0o077)
    stage="reconciliation"
    try:
        if args.reconciled_slot:
            result=reconcile(args.job,root,args.reconciled_slot,args.evidence)
        else:
            stage="credential-files"
            credentials=Path(os.environ["CREDENTIALS_DIRECTORY"])
            key=private_text(credentials/"anon-key")
            fingerprint=private_text(credentials/"anon-key-sha256")
            secret=private_text(credentials/"worker-secret")
            require(len(secret)>=32 and not any(ord(c)<33 or ord(c)>126 for c in secret),"Invalid worker secret")
            now=dt.datetime.now(dt.timezone.utc)
            stage="credential-identity"
            validate_key(key,fingerprint,int(now.timestamp()))
            stage="execution"
            result=run_once(args.job,root,now,lambda job:invoke(job,key,secret))
        print(json.dumps(result,sort_keys=True))
        return 0
    except (WorkerError,OSError,ValueError,KeyError) as error:
        # Log only fixed stage/class identifiers; exception strings can contain secrets.
        print(f"Worker failed at {stage} ({type(error).__name__}); inspect its private state receipt.",file=sys.stderr)
        return 1

if __name__=="__main__":
    sys.exit(main())

