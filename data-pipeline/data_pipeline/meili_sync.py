"""Full sync Supabase catalog tables → Meilisearch `parts` index."""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import uuid
import urllib.error
import urllib.request
from datetime import UTC, datetime
from typing import Any

from data_pipeline.meili_documents import build_catalog_documents

INDEX_UID = "parts"
PAGE_SIZE = 1000


def _env(name: str, default: str | None = None) -> str:
    val = os.environ.get(name, default)
    if not val:
        raise RuntimeError(f"Missing required env: {name}")
    return val


class MeiliHttpError(RuntimeError):
    def __init__(self, status: int):
        super().__init__(f"Meilisearch HTTP {status}")
        self.status = status


def _meili_request(
    host: str,
    api_key: str,
    method: str,
    path: str,
    body: dict[str, Any] | list[Any] | None = None,
) -> Any:
    url = f"{host.rstrip('/')}{path}"
    data = None
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    if body is not None:
        data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as exc:
        raise MeiliHttpError(exc.code) from exc


def wait_task(host: str, key: str, uid: int, timeout: float = 300) -> int:
    """Only an explicit successful task status counts as applied."""
    if type(uid) is not int or uid < 0:
        raise RuntimeError("Invalid Meilisearch task identity")
    deadline = time.monotonic() + timeout
    while True:
        task = _meili_request(host, key, "GET", f"/tasks/{uid}")
        if not isinstance(task, dict) or task.get("uid") != uid:
            raise RuntimeError("Unexpected Meilisearch task receipt")
        status = task.get("status")
        if status == "succeeded":
            return uid
        if status not in ("enqueued", "processing"):
            raise RuntimeError(f"Meilisearch task {uid} did not succeed ({status})")
        if time.monotonic() >= deadline:
            raise TimeoutError(f"Meilisearch task {uid} still unconfirmed; reconcile before retry")
        time.sleep(0.25)


def submit_task(host: str, key: str, method: str, path: str, body: Any = None) -> int:
    receipt = _meili_request(host, key, method, path, body)
    if not isinstance(receipt, dict):
        raise RuntimeError("Missing Meilisearch task receipt")
    return wait_task(host, key, receipt.get("taskUid"))


def ensure_index(host: str, master_key: str, index_uid: str = INDEX_UID) -> None:
    try:
        _meili_request(host, master_key, "GET", f"/indexes/{index_uid}")
    except MeiliHttpError as exc:
        if exc.status != 404:
            raise
        submit_task(
            host, master_key, "POST", "/indexes", {"uid": index_uid, "primaryKey": "id"}
        )
    submit_task(
        host,
        master_key,
        "PATCH",
        f"/indexes/{index_uid}/settings",
        {
            "searchableAttributes": [
                "search_blob",
                "oem_part_number",
                "description",
                "pnc_code",
                "category_name",
                "subcategory_name",
                "model_variant",
                "vin_prefix",
                "chassis_code",
                "engine_code",
                "oe_numbers",
                "superseded_by",
            ],
            "filterableAttributes": [
                "doc_kind",
                "category_name",
                "pnc_code",
                "chassis_code",
                "model_variant",
            ],
            "sortableAttributes": ["oem_part_number", "model_variant", "pnc_code"],
            "typoTolerance": {"enabled": True},
        },
    )


def fetch_all(supabase: Any, table: str, select: str = "*") -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    offset = 0
    while True:
        resp = (
            supabase.table(table)
            .select(select)
            .range(offset, offset + PAGE_SIZE - 1)
            .execute()
        )
        batch = resp.data or []
        rows.extend(batch)
        if len(batch) < PAGE_SIZE:
            break
        offset += PAGE_SIZE
    return rows


def push_documents(
    host: str, master_key: str, documents: list[dict[str, Any]], index_uid: str = INDEX_UID
) -> int:
    task_uid = 0
    for i in range(0, len(documents), 500):
        task_uid = submit_task(
            host, master_key, "POST", f"/indexes/{index_uid}/documents", documents[i:i+500]
        )
    return task_uid


def publish_index(host: str, master_key: str, documents: list[dict[str, Any]]) -> tuple[int, str]:
    """Build a fresh index and publish atomically. Never touch current data on stage failure."""
    ids = [d.get("id") for d in documents]
    if not ids or any(not isinstance(i, str) or not i for i in ids) or len(set(ids)) != len(ids):
        raise RuntimeError("Empty, missing or duplicate catalogue identities; current index retained")
    stage = f"{INDEX_UID}_rebuild_{uuid.uuid4().hex}"
    try:
        ensure_index(host, master_key, stage)
        push_documents(host, master_key, documents, stage)
        stats = _meili_request(host, master_key, "GET", f"/indexes/{stage}/stats")
        if not isinstance(stats, dict) or stats.get("numberOfDocuments") != len(ids) or stats.get("isIndexing") is not False:
            raise RuntimeError("Rebuilt index document count not verified")
        # Only create an empty public index if absent; do not change live settings.
        try:
            _meili_request(host, master_key, "GET", f"/indexes/{INDEX_UID}")
        except MeiliHttpError as exc:
            if exc.status != 404:
                raise
            submit_task(host, master_key, "POST", "/indexes", {"uid": INDEX_UID, "primaryKey": "id"})
        swap_uid = submit_task(host, master_key, "POST", "/swap-indexes", [{"indexes": [INDEX_UID, stage]}])
    except Exception as exc:
        # Retain the stage on ambiguous responses, especially an unconfirmed swap.
        # Its exact name is safe to report; the operator can inspect tasks and index stats.
        raise RuntimeError(f"Catalogue publication unconfirmed; inspect {stage} and task history") from exc
    return swap_uid, stage


def update_sync_state(supabase: Any, document_count: int, task_uid: int) -> None:
    supabase.table("catalog_meili_sync_state").upsert(
        {
            "id": 1,
            "last_full_sync_at": datetime.now(UTC).isoformat(),
            "document_count": document_count,
            "index_uid": INDEX_UID,
            "meili_task_uid": task_uid or None,
            "updated_at": datetime.now(UTC).isoformat(),
        }
    ).execute()


def run_full_sync(
    *,
    supabase_url: str | None = None,
    supabase_key: str | None = None,
    meili_host: str | None = None,
    meili_master_key: str | None = None,
    dry_run: bool = False,
) -> dict[str, Any]:
    supabase_url = supabase_url or _env("SUPABASE_URL")
    supabase_key = supabase_key or _env("SUPABASE_SERVICE_KEY", os.environ.get("SUPABASE_SERVICE_ROLE_KEY"))
    meili_host = meili_host or _env("MEILI_HOST", "http://127.0.0.1:7700")
    meili_master_key = meili_master_key or _env("MEILI_MASTER_KEY")

    try:
        from supabase import create_client
    except ImportError as exc:
        raise RuntimeError("Install supabase: pip install -e '.[supabase]'") from exc

    sb = create_client(supabase_url, supabase_key)

    vehicle_master = fetch_all(sb, "vehicle_master")
    pnc_categories = fetch_all(sb, "pnc_categories")
    part_fitment = fetch_all(sb, "part_fitment")
    stock_items = fetch_all(sb, "stock_items", "oem_part_number,description")
    oe_cross_refs = fetch_all(sb, "oe_cross_refs")

    documents = build_catalog_documents(
        vehicle_master=vehicle_master,
        pnc_categories=pnc_categories,
        part_fitment=part_fitment,
        stock_items=stock_items,
        oe_cross_refs=oe_cross_refs,
    )

    summary = {
        "documents": len(documents),
        "vehicle_master": len(vehicle_master),
        "pnc_categories": len(pnc_categories),
        "part_fitment": len(part_fitment),
        "stock_items": len(stock_items),
        "oe_cross_refs": len(oe_cross_refs),
        "dry_run": dry_run,
    }

    if dry_run:
        return summary

    task_uid, retired_index = publish_index(meili_host, meili_master_key, documents)
    # Metadata is a receipt of a verified swap, not merely queued tasks.
    # If metadata fails, retain the previous index for operator reconciliation.
    update_sync_state(sb, len(documents), task_uid)
    summary["meili_task_uid"] = task_uid
    summary["index_published"] = True
    # The old index now occupies the unique stage name. Cleanup only after
    # confirmed swap and metadata commit; never remove the current parts index.
    try:
        submit_task(meili_host, meili_master_key, "DELETE", f"/indexes/{retired_index}")
    except Exception:
        summary["cleanup_pending_index"] = retired_index
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Sync Supabase catalog → Meilisearch parts index")
    parser.add_argument("--full", action="store_true", help="Run full sync (default)")
    parser.add_argument("--dry-run", action="store_true", help="Build documents only; no Meili push")
    args = parser.parse_args(argv)

    if not args.full and not args.dry_run:
        parser.error("Specify --full and/or --dry-run")

    summary = run_full_sync(dry_run=args.dry_run)
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
