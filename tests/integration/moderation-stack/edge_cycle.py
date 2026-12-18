"""Real local Auth and Storage regression test. Refuses non-loopback endpoints."""
import json
import shlex
import sys
import urllib.error
import urllib.request
import uuid
from urllib.parse import urlparse, urlsplit

def env_file(path):
    result = {}
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            if "=" in line:
                key, value = line.strip().split("=", 1)
                parts = shlex.split(value)
                if parts:
                    result[key] = parts[0]
    return result

env = env_file(sys.argv[1])
base = env["API_URL"].rstrip("/")
if urlparse(base).hostname not in ("127.0.0.1", "localhost"):
    raise SystemExit("Only a local Supabase endpoint is permitted")
anon = env["ANON_KEY"]
service = env["SERVICE_ROLE_KEY"]

def request(method, path, key, body=None, token=None, content_type="application/json", extra=None):
    if not path.startswith("/"):
        raise ValueError("relative path required")
    headers = {"apikey": key, "Authorization": "Bearer " + (token or key)}
    if body is not None:
        headers["Content-Type"] = content_type
    headers.update(extra or {})
    data = body if isinstance(body, bytes) else json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()

def ok(result, label):
    status, body = result
    if not 200 <= status < 300:
        detail = body[:400].decode("utf-8", "replace") if isinstance(body, bytes) else str(body)[:400]
        raise AssertionError(f"{label}: HTTP {status} {detail}")
    return body

def denied(result, label):
    if 200 <= result[0] < 300:
        raise AssertionError(f"{label}: unexpected HTTP {result[0]}")


import base64
import time

def decode(result, label):
    return json.loads(ok(result, label))

def invoke(name, token, body):
    return request("POST", "/functions/v1/" + name, anon, body, token)

for attempt in range(90):
    try:
        internal = decode(invoke("test-config", None, {}), "test config")["url"].rstrip("/")
        break
    except (OSError, AssertionError, KeyError):
        time.sleep(2)
else:
    raise SystemExit("Local Edge runtime did not become ready")
if not internal.startswith(("http://kong:", "http://supabase_kong_", "http://127.0.0.1:", "http://localhost:")):
    raise SystemExit("Unexpected internal Supabase URL")

password = "Local-test-" + uuid.uuid4().hex + "!"
def user(role, school):
    email = "test-" + uuid.uuid4().hex + "@example.test"
    u = decode(request("POST", "/auth/v1/admin/users", service,
        {"email": email, "password": password, "email_confirm": True}), "create user")
    ok(request("POST", "/rest/v1/profiles", service,
        {"id": u["id"], "school_id": school, "role": role}), "profile")
    session = decode(request("POST", "/auth/v1/token?grant_type=password", anon,
        {"email": email, "password": password}), "login")
    return u["id"], session["access_token"]

author, token = user("student", "school-a")
peer, peer_token = user("council_member", "school-a")
admin, admin_token = user("school_admin", "school-a")
outsider, outsider_token = user("school_admin", "school-b")

def submit(body, who=token):
    return decode(invoke("submit-content", who, body), "submit")

def council(action, who=admin_token, **fields):
    return invoke("council-management", who, {"action": action, **fields})

def expect(value, message):
    if not value:
        raise AssertionError(message)

listing = {"kind": "listing", "title": "Учебник", "description": "Синтетическое объявление",
    "category": "Вещи", "price_text": "Бесплатно"}
safe = submit(listing)
expect(safe.get("ok") and safe.get("status") == "approved", "safe listing")
pending = submit({**listing, "description": "TEST_PROVIDER_DOWN"})
expect(pending.get("ok") and pending.get("status") == "pending", "outage listing")
listing_id = pending["listing"]["id"]
rows = decode(request("GET", "/rest/v1/listings?id=eq." + listing_id, anon, token=peer_token), "peer listings")
expect(rows == [], "pending listing visible to peer")
denied(council("review_manual_listing", token, target_id=listing_id, decision="approve"), "student review")
denied(council("review_manual_listing", outsider_token, target_id=listing_id, decision="approve"), "cross-school review")
ok(council("review_manual_listing", target_id=listing_id, decision="approve"), "approve listing")
rows = decode(request("GET", "/rest/v1/listings?id=eq." + listing_id, anon, token=peer_token), "approved listing")
expect(len(rows) == 1, "approved listing not visible")
own = submit({**listing, "description": "TEST_PROVIDER_DOWN"}, admin_token)
denied(council("review_manual_listing", admin_token, target_id=own["listing"]["id"], decision="approve"), "self review")
reject = submit({**listing, "description": "TEST_PROVIDER_LIMIT"})
ok(council("review_manual_listing", target_id=reject["listing"]["id"], decision="reject"), "reject listing")
for failure in ("TEST_PROVIDER_520", "TEST_PROVIDER_TIMEOUT"):
    result = submit({**listing, "description": failure})
    expect(result.get("ok") and result.get("status") == "pending", "provider failure must stay private")
contact = submit({**listing, "description": "Почта test@example.com"})
expect(not contact.get("ok"), "contact accepted")

# The storage guard test already created the pending bucket.
for bucket in ("listings-images",):
    ok(request("POST", "/storage/v1/bucket", service, {"id": bucket, "name": bucket, "public": False}), "bucket")
image = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l2cAAAAASUVORK5CYII=")
def stage_image():
    staged = author + "/listing_" + author + "_" + str(uuid.uuid4()) + ".png"
    ok(request("POST", "/storage/v1/object/listing-images-pending/" + staged, service, image, content_type="image/png"), "stage synthetic photo")
    return staged

path = author + "/listing_" + author + "_" + str(uuid.uuid4()) + ".png"
ok(request("POST", "/storage/v1/object/listing-images-pending/" + path, service, image, content_type="image/png"), "upload")
signed = decode(request("POST", "/storage/v1/object/sign/listing-images-pending/" + path, service, {"expiresIn": 300}), "sign")["signedURL"]
url = internal + (signed if signed.startswith("/storage/v1/") else "/storage/v1" + signed)
photo = submit({**listing, "image_url": url, "description": "TEST_PROVIDER_DOWN"})
expect(photo.get("ok") and photo.get("status") == "pending", "photo outage")
photo_retry = submit({**listing, "image_url": url, "description": "TEST_PROVIDER_DOWN"})
expect(photo_retry.get("ok") and photo_retry.get("status") == "pending"
    and photo_retry.get("listing", {}).get("id") == photo.get("listing", {}).get("id"),
    "same staged photo retry created a duplicate listing")
denied(request("GET", "/storage/v1/object/public/listing-images-pending/" + path, anon), "pending photo public")
ok(council("review_manual_listing", target_id=photo["listing"]["id"], decision="reject"), "reject pending photo")
rejected_rows = decode(request("GET", "/rest/v1/listings?id=eq." + photo["listing"]["id"], anon, token=peer_token), "rejected photo listing")
expect(len(rejected_rows) == 0, "rejected photo listing became public")

# A synthetic photo that needs manual review becomes public only after the school admin approves it.
manual_approve_path = author + "/listing_" + author + "_" + str(uuid.uuid4()) + ".png"
ok(request("POST", "/storage/v1/object/listing-images-pending/" + manual_approve_path, service, image, content_type="image/png"), "manual approval photo upload")
manual_approve_signed = decode(request("POST", "/storage/v1/object/sign/listing-images-pending/" + manual_approve_path, service, {"expiresIn": 300}), "manual approval photo sign")["signedURL"]
manual_approve_url = internal + (manual_approve_signed if manual_approve_signed.startswith("/storage/v1/") else "/storage/v1" + manual_approve_signed)
manual_approve = submit({**listing, "image_url": manual_approve_url, "description": "TEST_PROVIDER_DOWN"})
expect(manual_approve.get("ok") and manual_approve.get("status") == "pending", "manual approval photo was not held")
manual_approve_id = manual_approve["listing"]["id"]
denied(request("GET", "/storage/v1/object/public/listing-images-pending/" + manual_approve_path, anon), "manual review image publicly readable")
expect(decode(request("GET", "/rest/v1/listings?id=eq." + manual_approve_id, anon, token=peer_token), "hidden manual photo") == [], "manual review listing visible before approval")
ok(council("review_manual_listing", target_id=manual_approve_id, decision="approve"), "approve manual photo")
approved_rows = decode(request("GET", "/rest/v1/listings?id=eq." + manual_approve_id, anon, token=peer_token), "approved manual photo listing")
expect(len(approved_rows) == 1 and approved_rows[0].get("status") == "active", "approved manual listing not visible")
public_image_url = approved_rows[0].get("image_url") or ""
expect(public_image_url.startswith("https://test-project.supabase.co/storage/v1/object/public/listings-images/listing_" + author + "_"),
    "approved manual photo URL missing or not canonical HTTPS")
public_image_path = public_image_url.split("/storage/v1/object/public/listings-images/", 1)[1]
denied(request("GET", "/storage/v1/object/public/listings-images/" + public_image_path, anon), "approved school photo leaked publicly")
published_image_service = ok(request("GET", "/storage/v1/object/authenticated/listings-images/" + public_image_path, service), "approved private photo exists")
expect(published_image_service == image, "approved private photo bytes missing or changed")
peer_signed = decode(request("POST", "/storage/v1/object/sign/listings-images/" + public_image_path, anon, {"expiresIn": 300}, token=peer_token), "same-school signed photo")
peer_signed_url = peer_signed["signedURL"]
if peer_signed_url.startswith("/object/sign/"):
    peer_signed_url = internal + "/storage/v1" + peer_signed_url
elif peer_signed_url.startswith("/storage/v1/"):
    peer_signed_url = internal + peer_signed_url
signed_read = request("GET", peer_signed_url.removeprefix(internal) if peer_signed_url.startswith(internal) else peer_signed_url, anon)
if not 200 <= signed_read[0] < 300:
    parts = urlsplit(peer_signed_url)
    raise AssertionError(f"same-school signed photo HTTP {signed_read[0]} at {parts.scheme}://{parts.netloc}{parts.path}; signature present={bool(parts.query)}")
published_image = ok(signed_read, "approved same-school photo fetch")
expect(published_image == image, "approved manual photo bytes changed")
denied(request("POST", "/storage/v1/object/sign/listings-images/" + public_image_path, anon, {"expiresIn": 300}, token=outsider_token), "cross-school photo signing")

# A second rejected submission must not delete the first submission's staged file.
contact_path = author + "/listing_" + author + "_" + str(uuid.uuid4()) + ".png"
ok(request("POST", "/storage/v1/object/listing-images-pending/" + contact_path, service, image, content_type="image/png"), "contact photo upload")
contact_signed = decode(request("POST", "/storage/v1/object/sign/listing-images-pending/" + contact_path, service, {"expiresIn": 300}), "contact photo sign")["signedURL"]
contact_url = internal + (contact_signed if contact_signed.startswith("/storage/v1/") else "/storage/v1" + contact_signed)
contact_photo = submit({**listing, "image_url": contact_url, "description": "Почта test@example.com"})
expect(not contact_photo.get("ok"), "contact details accepted with a photo")
ok(request("GET", "/storage/v1/object/authenticated/listing-images-pending/" + contact_path, service), "staged file retained")
request("DELETE", "/storage/v1/object/listing-images-pending", anon, {"prefixes": [contact_path]}, token)
ok(request("GET", "/storage/v1/object/authenticated/listing-images-pending/" + contact_path, service), "client deletion blocked")
safe_path = author + "/listing_" + author + "_" + str(uuid.uuid4()) + ".png"
ok(request("POST", "/storage/v1/object/listing-images-pending/" + safe_path, service, image, content_type="image/png"), "safe photo upload")
safe_signed = decode(request("POST", "/storage/v1/object/sign/listing-images-pending/" + safe_path, service, {"expiresIn": 300}), "safe photo sign")["signedURL"]
safe_url = internal + (safe_signed if safe_signed.startswith("/storage/v1/") else "/storage/v1" + safe_signed)
safe_photo = submit({**listing, "image_url": safe_url})
expect(safe_photo.get("ok") and safe_photo.get("status") == "approved", "safe photo listing")

idea = submit({"kind": "idea", "text": "Добавить полку для книг"})
expect(idea.get("ok") and idea.get("status") == "approved", "safe idea")
idea_pending = submit({"kind": "idea", "text": "TEST_PROVIDER_DOWN"})
expect(idea_pending.get("ok") and idea_pending.get("status") == "pending", "idea outage")
idea_id = idea_pending["idea"]["id"]
rows = decode(request("GET", "/rest/v1/ideas?id=eq." + idea_id, anon, token=peer_token), "peer ideas")
expect(rows == [], "pending idea visible")
ok(council("review_text_idea", target_id=idea_id, decision="approve"), "review idea")
message = submit({"kind": "message", "body": "Добрый день", "receiver_id": peer})
expect(message.get("ok"), "safe message")
down = submit({"kind": "message", "body": "TEST_PROVIDER_DOWN", "receiver_id": peer})
expect(not down.get("ok") and down.get("status") == "pending", "message outage")
cross = invoke("submit-content", token, {"kind": "message", "body": "Добрый день", "receiver_id": outsider})
denied(cross, "cross-school message")

def rpc(name, body, who):
    return request("POST", "/rest/v1/rpc/" + name, anon, body, who)
listing_report = decode(rpc("report_content", {"p_kind": "listing", "p_target": safe["listing"]["id"], "p_reason": "spam"}, peer_token), "report listing")
decode(rpc("report_content", {"p_kind": "idea", "p_target": idea["idea"]["id"], "p_reason": "other"}, peer_token), "report idea")
decode(rpc("report_content", {"p_kind": "message", "p_target": message["message"]["id"], "p_reason": "other"}, peer_token), "report message")
denied(rpc("report_content", {"p_kind": "message", "p_target": message["message"]["id"], "p_reason": "other"}, outsider_token), "cross-school report")
denied(rpc("list_content_reports", {}, token), "student report queue")
reports = decode(rpc("list_content_reports", {}, admin_token), "admin report queue")
expect(len(reports) == 3, "missing reports")
expect(decode(rpc("list_content_reports", {}, outsider_token), "other school queue") == [], "cross-school reports")
expect(decode(rpc("resolve_content_report", {"p_id": listing_report, "p_state": "reviewed"}, admin_token), "review report") is True, "report decision")

def worker():
    return decode(request("POST", "/functions/v1/fam-listing-image-worker", anon,
        {"limit": 1}, extra={"x-fam-agent-token": "synthetic-worker-only"}), "image worker")
denied(request("POST", "/functions/v1/fam-listing-image-worker", anon, {"limit": 1}), "worker without token")
worker_path = stage_image()
queued = decode(request("POST", "/rest/v1/rpc/enqueue_listing_image_moderation_task", service, {
    "p_user_id": author, "p_title": "Фото", "p_description": "Синтетическое объявление",
    "p_category": "Вещи", "p_price_text": "Бесплатно", "p_school_id": "school-a",
    "p_image_path": worker_path
}), "enqueue listing photo")
result = worker()
expect(result.get("approved") == 1, "worker did not approve photo")
rows = decode(request("GET", "/rest/v1/listings?id=eq." + queued["listing_id"], service), "worker listing")
expect(rows[0]["photo_status"] == "approved" and rows[0]["image_url"], "photo state not approved")
retry_path = stage_image()
queued = decode(request("POST", "/rest/v1/rpc/enqueue_listing_image_moderation_task", service, {
    "p_user_id": author, "p_title": "Фото", "p_description": "TEST_IMAGE_520",
    "p_category": "Вещи", "p_price_text": "Бесплатно", "p_school_id": "school-a",
    "p_image_path": retry_path
}), "enqueue failed provider")
result = worker()
expect(result.get("retry") == 1, "worker did not retry")
rows = decode(request("GET", "/rest/v1/listings?id=eq." + queued["listing_id"], service), "retry listing")
expect(rows[0]["status"] == "active" and rows[0]["photo_status"] == "pending" and not rows[0]["image_url"],
    "retry photo must remain private")
expect(worker().get("claimed") == 0, "empty or delayed queue should not be claimed")


outage_path = stage_image()
both_down = decode(request("POST", "/rest/v1/rpc/enqueue_listing_image_moderation_task", service, {
    "p_user_id": author, "p_title": "Фото", "p_description": "TEST_PROVIDER_520",
    "p_category": "Вещи", "p_price_text": "Бесплатно", "p_school_id": "school-a", "p_image_path": outage_path
}), "enqueue unavailable provider")
expect(worker().get("retry") == 1, "full provider outage must retry")
rows = decode(request("GET", "/rest/v1/listings?id=eq." + both_down["listing_id"], service), "hidden listing")
expect(rows[0]["status"] == "hidden" and rows[0]["photo_status"] == "pending" and not rows[0]["image_url"],
    "unverified text and photo must remain hidden")

# Verify the real RPC bridges uncertain photos to the manual queue.
def service_rpc(name, payload):
    body = ok(request("POST", "/rest/v1/rpc/" + name, service, payload), name)
    return json.loads(body) if body else None
manual_path = stage_image()
manual = service_rpc("enqueue_listing_image_moderation_task", {
    "p_user_id": author, "p_title": "Фото", "p_description": "Синтетическое объявление",
    "p_category": "Вещи", "p_price_text": "Бесплатно", "p_school_id": "school-a", "p_image_path": manual_path
})
claimed = service_rpc("claim_listing_image_moderation_tasks", {"p_limit": 1})
expect(len(claimed) == 1, "manual photo claim")
expect(service_rpc("finish_listing_image_moderation_task", {
    "p_queue_id": claimed[0]["queue_id"], "p_attempts": claimed[0]["attempts"],
    "p_state": "retry", "p_publish_text_only": True
}), "text-only fallback")
service_rpc("test_make_listing_due", {"p_listing": manual["listing_id"]})
new_claim = service_rpc("claim_listing_image_moderation_tasks", {"p_limit": 1})[0]
expect(new_claim["attempts"] > claimed[0]["attempts"], "claim generation must increase")
expect(service_rpc("finish_listing_image_moderation_task", {
    "p_queue_id": claimed[0]["queue_id"], "p_attempts": claimed[0]["attempts"],
    "p_state": "approved", "p_image_url": "https://example.test/unused.png"
}) is False, "stale worker completed a newer claim")
expect(service_rpc("finish_listing_image_moderation_task", {
    "p_queue_id": new_claim["queue_id"], "p_attempts": new_claim["attempts"],
    "p_state": "manual_review", "p_reason_code": "image_requires_human_review"
}), "route manual photo")
items = decode(council("list_manual_listings"), "manual queue")["items"]
expect(any(x["listing_id"] == manual["listing_id"] and x["photo_only"] for x in items), "manual photo absent")
ok(council("review_manual_listing", target_id=manual["listing_id"], decision="reject"), "reject photo only")
rows = decode(request("GET", "/rest/v1/listings?id=eq." + manual["listing_id"], service), "photo decision")
expect(rows[0]["status"] == "active" and rows[0]["photo_status"] == "rejected" and not rows[0]["image_url"],
    "photo rejection must preserve approved text")

expect(service_rpc("finish_listing_image_moderation_task", {
    "p_queue_id": new_claim["queue_id"], "p_attempts": new_claim["attempts"],
    "p_state": "approved", "p_image_url": "https://example.test/unused.png"
}) is False, "late worker reversed manual rejection")

ok(request("POST", "/storage/v1/bucket", service, {"id": "avatars", "name": "avatars", "public": False}), "avatar bucket")
avatar_path = author + "/avatar_" + author + "_" + str(uuid.uuid4()) + ".png"
ok(request("POST", "/storage/v1/object/avatars-pending/" + avatar_path, service, image, content_type="image/png"), "avatar upload")
signed = decode(request("POST", "/storage/v1/object/sign/avatars-pending/" + avatar_path, service, {"expiresIn": 300}), "avatar sign")["signedURL"]
avatar_url = internal + (signed if signed.startswith("/storage/v1/") else "/storage/v1" + signed)
avatar = submit({"kind": "avatar", "image_url": avatar_url})
expect(avatar.get("status") == "pending", "avatar queue")
expect(worker().get("avatar_approved") == 1, "avatar worker approval")
print("Local Edge listing, photo, idea, message, reports, worker, outage, privacy and role checks passed")


