#!/usr/bin/env python3
"""Incremental public-retail Meilisearch index. No private EPC or price data is indexed."""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

INDEX = "storefront_retail"
SETTINGS = {
    "searchableAttributes": ["title", "category"],
    "displayedAttributes": ["id", "title", "category"],
    "synonyms": {"tyre": ["tire"], "tire": ["tyre"], "damper": ["shock absorber"],
                 "shock absorber": ["damper"], "air cleaner": ["air filter"],
                 "air filter": ["air cleaner"], "brake pad": ["break pad"]},
}
PAGE = 50

class HttpError(RuntimeError):
    def __init__(self, status):
        self.status = status
        super().__init__(f"HTTP {status}")

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise RuntimeError("Unexpected index API redirect")

def request(base, key, method, path, body=None, supabase=False):
    headers = {"Authorization": "Bearer " + key, "Content-Type": "application/json"}
    if supabase:
        headers["apikey"] = key
    payload = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(base.rstrip("/") + path, data=payload, headers=headers, method=method)
    try:
        with urllib.request.build_opener(NoRedirect()).open(req, timeout=20) as res:
            raw = res.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as exc:
        raise HttpError(exc.code) from exc

def rpc(base, key, name, args):
    rows = request(base, key, "POST", "/rest/v1/rpc/" + name, args, supabase=True)
    if not isinstance(rows, list):
        raise RuntimeError("Invalid source page")
    return rows

def source_documents(base, key):
    """Read canonical IDs by keyset and public projection; no arbitrary first-page cap."""
    result = {}
    after = None
    while True:
        args = {"p_after": after, "p_limit": PAGE}
        page = rpc(base, key, "storefront_embedding_page", args)
        ids = [str(uuid.UUID(row["stock_item_id"])) for row in page]
        if not ids:
            break
        if ids != sorted(set(ids)) or (after and ids[0] <= after) or len(ids) > PAGE:
            raise RuntimeError("Invalid source cursor")
        sources = rpc(base, key, "storefront_embedding_sources", args)
        allowed = set(ids)
        for row in sources:
            if row.get("source_key") != "text":
                continue
            item = str(uuid.UUID(row["stock_item_id"]))
            if item not in allowed or item in result or not isinstance(row.get("title"), str):
                raise RuntimeError("Invalid public product source")
            result[item] = {"id": item, "title": row["title"][:500],
                            "category": str(row.get("category") or "")[:200]}
        after = ids[-1]
    return result

def wait_task(base, key, receipt):
    task = receipt.get("taskUid") if isinstance(receipt, dict) else None
    if type(task) is not int or task < 0:
        raise RuntimeError("Invalid Meilisearch task receipt")
    until = time.monotonic() + 60
    while time.monotonic() < until:
        value = request(base, key, "GET", f"/tasks/{task}")
        if value.get("uid") != task:
            raise RuntimeError("Mismatched Meilisearch task")
        if value.get("status") == "succeeded":
            return task
        if value.get("status") not in ("enqueued", "processing"):
            raise RuntimeError("Meilisearch task failed")
        time.sleep(.2)
    raise RuntimeError("Meilisearch task unconfirmed")

def mutate(base, key, method, path, body=None):
    return wait_task(base, key, request(base, key, method, path, body))

def existing_documents(base, key):
    result = {}
    offset = 0
    while True:
        page = request(base, key, "GET", f"/indexes/{INDEX}/documents?limit=200&offset={offset}&fields=id,title,category")
        rows = page.get("results") if isinstance(page, dict) else None
        if not isinstance(rows, list):
            raise RuntimeError("Invalid index page")
        for row in rows:
            item = str(uuid.UUID(row["id"]))
            if item in result:
                raise RuntimeError("Duplicate indexed ID")
            result[item] = {"id": item, "title": row.get("title"), "category": row.get("category")}
        if len(rows) < 200:
            break
        offset += len(rows)
    return result

def sync(base, key, desired):
    # Only this dedicated retail index may be written; technical EPC 'parts' is untouched.
    try:
        request(base, key, "GET", f"/indexes/{INDEX}")
    except HttpError as e:
        if e.status != 404:
            raise
        mutate(base, key, "POST", "/indexes", {"uid": INDEX, "primaryKey": "id"})
    settings = request(base, key, "GET", f"/indexes/{INDEX}/settings")
    change = {k: v for k, v in SETTINGS.items() if settings.get(k) != v}
    if change:
        mutate(base, key, "PATCH", f"/indexes/{INDEX}/settings", change)
    old = existing_documents(base, key)
    changed = [row for item, row in desired.items() if old.get(item) != row]
    removed = sorted(set(old) - set(desired))
    for i in range(0, len(changed), 200):
        mutate(base, key, "POST", f"/indexes/{INDEX}/documents", changed[i:i+200])
    for i in range(0, len(removed), 200):
        mutate(base, key, "POST", f"/indexes/{INDEX}/documents/delete-batch", removed[i:i+200])
    actual = existing_documents(base, key)
    if actual != desired:
        raise RuntimeError("Retail index reconciliation failed")
    return {"indexed": len(actual), "updated": len(changed), "removed": len(removed)}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    # Credentials remain on the server, passed in protected environment or systemd credentials.
    def credential(name, env):
        directory = os.environ.get("CREDENTIALS_DIRECTORY")
        return (Path(directory) / name).read_text().strip() if directory else os.environ[env]
    try:
        sb = os.environ.get("SUPABASE_URL", "https://api.nissangtrauto.co.zw")
        meili = os.environ["MEILI_HOST"]
        sb_key = credential("supabase-service-key", "SUPABASE_SERVICE_ROLE_KEY")
        index_key = credential("meili-retail-index-key", "MEILI_RETAIL_INDEX_KEY")
        docs = source_documents(sb, sb_key)
        result = {"source_documents":len(docs)} if args.dry_run else sync(meili, index_key, docs)
        print(json.dumps(result, sort_keys=True))
        return 0
    except Exception as exc:
        # Never print response bodies or credentials.
        print("Retail index refresh failed: " + type(exc).__name__, file=sys.stderr)
        return 1

if __name__ == "__main__":
    sys.exit(main())
