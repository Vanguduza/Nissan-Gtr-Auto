"""Exercise the seeded WAHA receipt and draft contracts over disposable PostgREST."""
import base64
import hashlib
import hmac
import ipaddress
import json
from concurrent.futures import ThreadPoolExecutor
import os
import sys
import time
from urllib.error import HTTPError
from urllib.parse import urlparse
from urllib.request import ProxyHandler, Request, build_opener

OWNER = "00000000-0000-4000-8000-000000000001"
OTHER_CUSTOMER = "00000000-0000-4000-8000-000000000009"
INVOICE = "00000000-0000-4000-8000-000000000011"
OUTBOX = "00000000-0000-4000-8000-000000000031"
BINDING = {"p_session": "fixture", "p_account_id": "111@c.us", "p_generation": 1}
OPENER = build_opener(ProxyHandler({}))


def encoded(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=")


def fixture_jwt(secret, role, **claims):
    payload = {"role": role, "exp": int(time.time()) + 300, **claims}
    unsigned = b".".join([
        encoded(b'{"alg":"HS256","typ":"JWT"}'),
        encoded(json.dumps(payload).encode()),
    ])
    signature = hmac.digest(secret, unsigned, hashlib.sha256)
    return (unsigned + b"." + encoded(signature)).decode()


def rpc(base, name, args, token=None, expected_status=200):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = Request(f"{base}/rpc/{name}", json.dumps(args).encode(), headers)
    try:
        response = OPENER.open(request, timeout=5)
    except HTTPError as error:
        response = error
    with response:
        body = response.read()
        if response.status != expected_status:
            raise AssertionError(f"{name} returned HTTP {response.status}, expected {expected_status}")
        return json.loads(body) if body else None


def equal(name, result, expected):
    if result != expected:
        raise AssertionError(f"{name} did not match expected fixture result")
    print(f"PASS {name}")


def test(base, secret):
    base = base.rstrip("/")
    url = urlparse(base)
    if url.scheme != "http" or not url.hostname or url.username or url.path:
        raise ValueError("Expected an isolated fixture URL")
    if not ipaddress.ip_address(url.hostname).is_private:
        raise ValueError("Expected an isolated fixture IP")
    owner = fixture_jwt(secret, "authenticated", sub=OWNER)
    other = fixture_jwt(secret, "authenticated", sub=OTHER_CUSTOMER)
    anonymous = fixture_jwt(secret, "authenticated", sub=OWNER, is_anonymous=True)
    service = fixture_jwt(secret, "service_role")
    staff_id = "00000000-0000-4000-8000-000000000041"
    staff = fixture_jwt(secret, "authenticated", sub=staff_id, fixture_staff_role="sales")
    colleague = fixture_jwt(secret, "authenticated", sub="00000000-0000-4000-8000-000000000042", fixture_staff_role="warehouse")
    invoice = {"p_invoice_id": INVOICE}
    outbox = {"p_outbox_id": OUTBOX}

    rpc(base, "get_my_waha_receipt", invoice, expected_status=401)
    print("PASS unauthenticated status denied")
    equal("cross-customer status hidden", rpc(base, "get_my_waha_receipt", invoice, other), None)
    equal("anonymous identity status hidden", rpc(base, "get_my_waha_receipt", invoice, anonymous), None)
    equal("cross-customer request denied", rpc(base, "request_waha_receipt", outbox, other), False)
    equal("owner sees masked availability", rpc(base, "get_my_waha_receipt", invoice, owner), {
        "state": "available", "requestId": OUTBOX, "phoneSuffix": "0000",
        "canRequest": True, "canCancel": False,
    })
    equal("owner requests receipt", rpc(base, "request_waha_receipt", outbox, owner), True)
    equal("queued projection", rpc(base, "get_my_waha_receipt", invoice, owner)["state"], "queued")
    equal("anonymous identity cannot cancel", rpc(base, "revoke_waha_receipt", outbox, anonymous), False)
    equal("cross-customer cancellation denied", rpc(base, "revoke_waha_receipt", outbox, other), False)
    rpc(base, "claim_waha_receipt", BINDING, owner, expected_status=403)
    print("PASS customer cannot claim outbound receipt")
    with ThreadPoolExecutor(max_workers=4) as workers:
        claims = list(workers.map(lambda _: rpc(base, "claim_waha_receipt", BINDING, service), range(4)))
    equal("concurrent workers claim one exact receipt", [claim["id"] for claim in claims if claim], [OUTBOX])
    admission = {**BINDING, "p_id": OUTBOX, "p_attempt": 1}
    with ThreadPoolExecutor(max_workers=4) as workers:
        decisions = list(workers.map(lambda _: rpc(base, "admit_waha_receipt", admission, service), range(4)))
    equal("concurrent admission succeeds exactly once", decisions.count(True), 1)
    equal("admission remains single use after the race", rpc(base, "admit_waha_receipt", admission, service), False)
    equal("admitted receipt cannot be cancelled", rpc(base, "revoke_waha_receipt", outbox, owner), False)
    result = {**admission, "p_disposition": "submitted", "p_provider_message_id": "synthetic_id"}
    ack = {"kind": "ack", "key": "fixture:synthetic_id:read", "messageId": "synthetic_id", "stage": "read"}
    equal("early read acknowledgement accepted", rpc(base, "ingest_gtr_waha_event", {**BINDING, "p_event": ack}, service), "stored")
    equal("unbound acknowledgement leaves the receipt processing", rpc(base, "get_my_waha_receipt", invoice, owner)["state"], "processing")
    equal("service commits exact provider message identity", rpc(base, "finish_waha_receipt", result, service), True)
    equal("early acknowledgement reconciles through exact provider identity", rpc(base, "get_my_waha_receipt", invoice, owner)["state"], "read")
    delayed = {"kind": "ack", "key": "fixture:synthetic_id:delivered", "messageId": "synthetic_id", "stage": "delivered"}
    equal("delayed older acknowledgement stored as audit evidence", rpc(base, "ingest_gtr_waha_event", {**BINDING, "p_event": delayed}, service), "stored")
    equal("delayed older acknowledgement cannot regress the customer state", rpc(base, "get_my_waha_receipt", invoice, owner)["state"], "read")

    message = {"kind": "inbound", "key": "fixture:msg", "messageId": "msg", "sender": "123@lid", "text": "Do you stock oil filters?"}
    inbound = {**BINDING, "p_event": message}
    with ThreadPoolExecutor(max_workers=4) as workers:
        outcomes = list(workers.map(lambda _: rpc(base, "ingest_gtr_waha_event", inbound, service), range(4)))
    equal("concurrent inbound webhook delivery is written once", sorted(outcomes), ["duplicate", "duplicate", "duplicate", "stored"])
    equal("stale account generation cannot persist the same inbound event", rpc(base, "ingest_gtr_waha_event", {**inbound, "p_generation": 2}, service), "inactive")
    rpc(base, "next_gtr_waha_support_event", BINDING, owner, expected_status=403)
    print("PASS customer cannot access draft inbox")
    claimed = rpc(base, "next_gtr_waha_support_event", BINDING, service)
    equal("worker receives exact inbound message and ownership epoch", claimed, {**message, "ownershipVersion": 1})
    draft = {**BINDING, "p_event_key": message["key"], "p_kind": "handoff", "p_text": "Synthetic draft", "p_ownership_version": claimed["ownershipVersion"]}
    rpc(base, "list_gtr_waha_support_conversations", {}, owner, expected_status=403)
    print("PASS customer cannot access staff conversations")
    conversations = rpc(base, "list_gtr_waha_support_conversations", {}, staff)
    equal("staff receives one unlinked conversation", len(conversations), 1)
    thread = conversations[0]
    equal("staff contact display is masked", thread["contact_suffix"], "123")
    thread_id = {"p_conversation_id": thread["id"]}
    messages = rpc(base, "list_gtr_waha_support_messages", thread_id, staff)
    equal("staff receives exact inbound content", messages[0]["message_text"], message["text"])
    takeover = {**thread_id, "p_expected_version": thread["ownership_version"], "p_take_over": True}
    equal("staff takes ownership", rpc(base, "set_gtr_waha_support_ownership", takeover, staff), 2)
    equal("stale version cannot take ownership", rpc(base, "set_gtr_waha_support_ownership", takeover, staff), None)
    release = {**takeover, "p_expected_version": 2, "p_take_over": False}
    equal("other staff cannot release assignment", rpc(base, "set_gtr_waha_support_ownership", release, colleague), None)
    equal("human ownership pauses draft selection", rpc(base, "next_gtr_waha_support_event", BINDING, service), None)
    equal("draft already in progress is suppressed", rpc(base, "store_gtr_waha_support_draft", draft, service), "conflict")
    equal("assigned staff can restore draft processing", rpc(base, "set_gtr_waha_support_ownership", release, staff), 3)
    equal("takeover and release invalidate the in-flight draft", rpc(base, "store_gtr_waha_support_draft", draft, service), "conflict")
    refreshed = rpc(base, "next_gtr_waha_support_event", BINDING, service)
    equal("resumed draft is selected under current ownership", refreshed["ownershipVersion"], 3)
    draft["p_ownership_version"] = refreshed["ownershipVersion"]
    equal("review draft persisted", rpc(base, "store_gtr_waha_support_draft", draft, service), "stored")
    equal("draft replay deduplicated", rpc(base, "store_gtr_waha_support_draft", draft, service), "duplicate")
    equal("drafted event no longer queued", rpc(base, "next_gtr_waha_support_event", BINDING, service), None)
    messages = rpc(base, "list_gtr_waha_support_messages", thread_id, staff)
    equal("staff can review the saved draft", messages[0]["draft_text"], draft["p_text"])

    rpc(base, "list_gtr_waha_catalogue_activity", {}, owner, expected_status=403)
    print("PASS customer cannot access product-match activity")
    rpc(base, "list_gtr_waha_catalogue_activity", {"p_days": 365}, staff, expected_status=400)
    print("PASS unsupported activity period denied")

    rpc(base, "get_gtr_waha_staff_queue_health", {}, owner, expected_status=403)
    print("PASS customer cannot access transport queue metrics")
    rpc(base, "get_gtr_waha_staff_reply_health", {}, owner, expected_status=403)
    print("PASS customer cannot access support reply queue metrics")
    queue = rpc(base, "get_gtr_waha_staff_queue_health", {}, staff)[0]
    equal("staff sees one configured account and one processed event", [queue["enabled_accounts"], queue["recent_inbound"]], [1, 1])
    equal("staff sees reviewed message does not await processing", queue["awaiting_draft"], 0)
    equal("health counts submitted separately from uncertain", [queue["submitted_receipts"], queue["uncertain_receipts"]], [1, 0])
    equal("normal traffic has no expired or overdue receipt claims", [queue["expired_pre_admission"], queue["overdue_admitted"]], [0, 0])

    page_rpc = "list_gtr_waha_support_conversation_page"
    rpc(base, page_rpc, {}, owner, expected_status=403)
    print("PASS customer cannot access filtered staff inbox")
    rpc(base, page_rpc, {"p_before_id": thread["id"]}, staff, expected_status=400)
    print("PASS incomplete inbox cursor denied")
    equal("masked suffix finds the staff conversation", rpc(base, page_rpc, {"p_contact_suffix": "123"}, staff)[0]["id"], thread["id"])
    equal("irrelevant suffix returns no conversation", rpc(base, page_rpc, {"p_contact_suffix": "7777"}, staff), [])
    equal("released conversation is omitted from assigned-to-me", rpc(base, page_rpc, {"p_assignment": "mine"}, staff), [])
    approval_rpc = "approve_gtr_waha_support_draft"
    approval = {"p_draft_id": messages[0]["draft_id"], "p_expected_version": 3, "p_text": "Approved response by staff"}
    rpc(base, approval_rpc, approval, owner, expected_status=403)
    print("PASS customer cannot approve WhatsApp drafts")
    equal("unassigned staff cannot approve draft", rpc(base, approval_rpc, approval, staff), False)
    equal("staff retakes the conversation for review", rpc(base, "set_gtr_waha_support_ownership", {**takeover, "p_expected_version": 3}, staff), 4)
    equal("takeover invalidates approval from the old version", rpc(base, approval_rpc, approval, staff), False)
    approval["p_expected_version"] = 4
    equal("a different staff member cannot approve the assigned draft", rpc(base, approval_rpc, approval, colleague), False)
    rpc(base, approval_rpc, {**approval, "p_text": "   "}, staff, expected_status=400)
    print("PASS empty draft editing is rejected")
    equal("assigned staff approves the edited draft", rpc(base, approval_rpc, approval, staff), True)
    equal("identical approval retry is idempotent", rpc(base, approval_rpc, approval, staff), True)
    equal("approved text cannot be overwritten", rpc(base, approval_rpc, {**approval, "p_text": "Different"}, staff), False)
    reviewed = rpc(base, "list_gtr_waha_support_messages", thread_id, staff)[0]
    equal("staff sees immutable approved text alongside original draft", [reviewed["approved_text"], reviewed["draft_text"]], [approval["p_text"], draft["p_text"]])
    equal("staff releases the reviewed conversation", rpc(base, "set_gtr_waha_support_ownership", {**release, "p_expected_version": 4}, staff), 5)

    next_message = {**message, "key": "fixture:staff-page", "messageId": "staff-page", "sender": "7777@lid"}
    equal("second conversation committed for pagination", rpc(base, "ingest_gtr_waha_event", {**BINDING, "p_event": next_message}, service), "stored")
    latest = rpc(base, page_rpc, {"p_limit": 1, "p_assignment": "unassigned"}, staff)[0]
    equal("latest conversation is first", latest["contact_suffix"], "7777")
    previous = rpc(base, page_rpc, {"p_limit": 1, "p_before_at": latest["last_message_at"], "p_before_id": latest["id"]}, staff)
    equal("cursor returns older conversation without duplicate", [record["id"] for record in previous], [thread["id"]])
    equal("archive pagination fixture draft", rpc(base, "store_gtr_waha_support_draft", {**draft, "p_event_key": next_message["key"], "p_ownership_version": 1}, service), "stored")
    coverage = "get_gtr_waha_catalogue_coverage"
    rpc(base, coverage, {}, owner, expected_status=403)
    print("PASS customer cannot access catalogue coverage")
    for key, outcome in [("missing-part-1", "no_public_match"), ("missing-part-2", "no_public_match"), ("lookup-failed", "lookup_unavailable")]:
        enquiry = {**message, "key": "fixture:" + key, "messageId": key, "sender": "7777@lid"}
        equal("catalogue fixture enquiry stored", rpc(base, "ingest_gtr_waha_event", {**BINDING, "p_event": enquiry}, service), "stored")
        result = {**draft, "p_event_key": enquiry["key"], "p_ownership_version": 1, "p_product_ids": [], "p_catalogue_outcome": outcome}
        equal("classified draft stored once", rpc(base, "store_gtr_waha_support_draft", result, service), "stored")
        equal("classified draft replay does not inflate coverage", rpc(base, "store_gtr_waha_support_draft", result, service), "duplicate")
    equal("catalogue coverage deduplicates conversation and separates outages", rpc(base, coverage, {}, staff), [{
        "no_match_conversations": 1, "no_match_messages": 2, "lookup_unavailable_messages": 1,
    }])




if __name__ == "__main__":
    test(sys.argv[1], os.environ["GTR_WAHA_HTTP_FIXTURE_SECRET"].encode())
