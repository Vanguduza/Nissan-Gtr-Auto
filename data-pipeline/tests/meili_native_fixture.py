"""Real Meilisearch API fixture restricted to disposable CI."""
import os,time,uuid
from data_pipeline import meili_sync as sync

def main():
    assert os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("CI")=="true"
    host="http://127.0.0.1:17700"
    key="gtr-ci-meili-fixture-only-123456789"
    for _ in range(40):
        try:
            if sync._meili_request(host,key,"GET","/health").get("status")=="available":
                break
        except OSError:
            pass
        time.sleep(1)
    else:raise RuntimeError("Disposable Meili server did not start")
    docs=[{"id":"part_A","doc_kind":"part","oem_part_number":"ABC123","search_blob":"ABC123 brake pad","category_name":"brakes"},{"id":"vehicle_B","doc_kind":"vehicle","model_variant":"Fixture car","search_blob":"Fixture car"}]
    old=[{"id":"retired","doc_kind":"part","search_blob":"Retired part"}]
    sync.ensure_index(host,key)
    sync.push_documents(host,key,old)
    task,previous=sync.publish_index(host,key,docs)
    assert sync._meili_request(host,key,"GET","/indexes/parts/stats")["numberOfDocuments"]==2
    assert sync._meili_request(host,key,"GET",f"/indexes/{previous}/stats")["numberOfDocuments"]==1
    response=sync._meili_request(host,key,"POST","/indexes/parts/search",{"q":"ABC123","filter":"doc_kind = \"part\"","facets":["category_name"]})
    assert [h["id"] for h in response["hits"]]==["part_A"]
    assert response["facetDistribution"]["category_name"]["brakes"]==1
    response=sync._meili_request(host,key,"POST","/indexes/parts/search",{"q":"Retired"})
    assert not response["hits"]
    sync.submit_task(host,key,"DELETE",f"/indexes/{previous}")
    try:
        sync._meili_request(host,key,"GET",f"/indexes/{previous}")
        raise AssertionError("Retired index not removed")
    except sync.MeiliHttpError as exc:assert exc.status==404
    print("PASS native Meilisearch: verified tasks, index swap, stale document removal, search/facets and retired-index cleanup",flush=True)
if __name__=="__main__":main()
