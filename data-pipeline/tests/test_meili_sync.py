"""Regression tests for verified catalogue index publication (no live network)."""
import unittest
import sys
from types import SimpleNamespace
from unittest.mock import patch
from data_pipeline import meili_sync as sync

DOCS=[{"id":"part_A"},{"id":"part_B"}]

class Fixture:
    def __init__(self):
        self.indexes={"parts":[{"id":"old"}]}
        self.tasks={}
        self.operations=[]
        self.fail_document=False
        self.bad_count=False
        self.fail_swap=False
        self.next_uid=1

    def request(self, host, key, method, path, body=None):
        self.operations.append((method,path,body))
        if method=="GET" and path.startswith("/tasks/"):
            return self.tasks[int(path.split("/")[-1])]
        if method=="GET" and path.endswith("/stats"):
            uid=path.split("/")[2]
            return {"numberOfDocuments":len(self.indexes[uid])+(1 if self.bad_count else 0),"isIndexing":False}
        if method=="GET" and path.startswith("/indexes/"):
            uid=path.split("/")[2]
            if uid not in self.indexes:raise sync.MeiliHttpError(404)
            return {"uid":uid}
        state="succeeded"
        if method=="POST" and path=="/indexes":
            self.indexes[body["uid"]]=[]
        elif method=="PATCH" and path.endswith("/settings"):
            pass
        elif method=="POST" and path.endswith("/documents"):
            if self.fail_document:state="failed"
            else:self.indexes[path.split("/")[2]].extend(body)
        elif method=="POST" and path=="/swap-indexes":
            a,b=body[0]["indexes"]
            if self.fail_swap:state="failed"
            else:self.indexes[a],self.indexes[b]=self.indexes[b],self.indexes[a]
        elif method=="DELETE" and path.startswith("/indexes/"):
            del self.indexes[path.split("/")[2]]
        else:raise AssertionError((method,path))
        uid=self.next_uid;self.next_uid+=1
        self.tasks[uid]={"uid":uid,"status":state}
        return {"taskUid":uid}

class Tests(unittest.TestCase):
    def test_atomic_replacement_and_preserved_previous_index(self):
        f=Fixture()
        with patch.object(sync,"_meili_request",side_effect=f.request):
            uid,old=sync.publish_index("fixture","fixture",DOCS)
        self.assertEqual(f.indexes["parts"],DOCS)
        self.assertEqual(f.indexes[old],[{"id":"old"}])
        self.assertEqual(f.tasks[uid]["status"],"succeeded")
        self.assertTrue(old.startswith("parts_rebuild_"))
        self.assertFalse(any(m=="DELETE" for m,_,_ in f.operations))
        self.assertEqual(len([1 for m,p,_ in f.operations if m=="GET" and p.startswith("/tasks/")]),4)

    def test_failed_stage_retains_public_index(self):
        for attr in ("fail_document","bad_count","fail_swap"):
            f=Fixture();setattr(f,attr,True)
            with patch.object(sync,"_meili_request",side_effect=f.request):
                with self.assertRaisesRegex(RuntimeError,"publication unconfirmed"):
                    sync.publish_index("fixture","fixture",DOCS)
            self.assertEqual(f.indexes["parts"],[{"id":"old"}])
            self.assertFalse(any(m=="DELETE" for m,_,_ in f.operations))

    def test_empty_or_duplicate_input_never_mutates(self):
        for docs in ([],[{"id":"same"},{"id":"same"}],[{"bad":"id"}]):
            with patch.object(sync,"_meili_request") as call:
                with self.assertRaisesRegex(RuntimeError,"catalogue identities"):
                    sync.publish_index("fixture","fixture",docs)
                call.assert_not_called()

    def test_missing_index_created_only_after_verified_stage(self):
        f=Fixture();del f.indexes["parts"]
        with patch.object(sync,"_meili_request",side_effect=f.request):
            sync.publish_index("fixture","fixture",DOCS)
        self.assertEqual(f.indexes["parts"],DOCS)
        self.assertLess(next(i for i,(_,p,_) in enumerate(f.operations) if p.endswith("/stats")),
                        next(i for i,(m,p,b) in enumerate(f.operations) if m=="POST" and p=="/indexes" and b["uid"]=="parts"))

    def test_permission_error_never_creates_index(self):
        with patch.object(sync,"_meili_request",side_effect=sync.MeiliHttpError(403)) as request:
            with self.assertRaises(sync.MeiliHttpError):sync.ensure_index("fixture","fixture")
            request.assert_called_once()

    def test_task_wait_polls_until_succeeded(self):
        with patch.object(sync,"_meili_request",side_effect=[{"uid":1,"status":"enqueued"},{"uid":1,"status":"processing"},{"uid":1,"status":"succeeded"}]) as request,patch.object(sync.time,"sleep"):
            self.assertEqual(sync.wait_task("fixture","fixture",1),1)
            self.assertEqual(request.call_count,3)

    def test_timeout_and_wrong_task_are_not_success(self):
        with patch.object(sync,"_meili_request",return_value={"uid":1,"status":"processing"}):
            with self.assertRaises(TimeoutError):sync.wait_task("fixture","fixture",1,timeout=0)
        with patch.object(sync,"_meili_request",return_value={"uid":2,"status":"succeeded"}):
            with self.assertRaisesRegex(RuntimeError,"Unexpected"):
                sync.wait_task("fixture","fixture",1)
        with patch.object(sync,"_meili_request",return_value={"taskUid":None}):
            with self.assertRaisesRegex(RuntimeError,"Invalid"):
                sync.submit_task("fixture","fixture","POST","/indexes",{})

    def test_metadata_only_after_publication_and_cleanup_only_after_metadata(self):
        fake=SimpleNamespace(create_client=lambda *_:object())
        f=Fixture()
        with patch.dict(sys.modules,{"supabase":fake}),patch.object(sync,"fetch_all",return_value=[]),patch.object(sync,"build_catalog_documents",return_value=DOCS),patch.object(sync,"_meili_request",side_effect=f.request),patch.object(sync,"update_sync_state") as record:
            def check(*args):
                self.assertEqual(f.indexes["parts"],DOCS)
                self.assertTrue(any(n.startswith("parts_rebuild_") for n in f.indexes))
            record.side_effect=check
            result=sync.run_full_sync(supabase_url="fixture",supabase_key="fixture",meili_host="fixture",meili_master_key="fixture")
            self.assertTrue(result["index_published"])
            self.assertEqual(list(f.indexes),["parts"])
            record.assert_called_once()

    def test_metadata_failure_retains_previous_index(self):
        fake=SimpleNamespace(create_client=lambda *_:object())
        f=Fixture()
        with patch.dict(sys.modules,{"supabase":fake}),patch.object(sync,"fetch_all",return_value=[]),patch.object(sync,"build_catalog_documents",return_value=DOCS),patch.object(sync,"_meili_request",side_effect=f.request),patch.object(sync,"update_sync_state",side_effect=RuntimeError("fixture metadata failure")):
            with self.assertRaisesRegex(RuntimeError,"fixture metadata failure"):
                sync.run_full_sync(supabase_url="fixture",supabase_key="fixture",meili_host="fixture",meili_master_key="fixture")
        self.assertEqual(f.indexes["parts"],DOCS)
        self.assertEqual(len(f.indexes),2)
        self.assertFalse(any(m=="DELETE" for m,_,_ in f.operations))

    def test_all_chunks_confirmed(self):
        f=Fixture();f.indexes["stage"]=[]
        docs=[{"id":str(i)} for i in range(501)]
        with patch.object(sync,"_meili_request",side_effect=f.request):
            sync.push_documents("fixture","fixture",docs,"stage")
        self.assertEqual(f.indexes["stage"],docs)
        self.assertEqual(len(f.tasks),2)

if __name__=="__main__":unittest.main()
