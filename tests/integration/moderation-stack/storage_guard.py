"""Real local Auth and Storage regression test. Refuses non-loopback endpoints."""
import json
import shlex
import sys
import urllib.error
import urllib.request
import uuid
from urllib.parse import urlparse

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
        raise AssertionError(f"{label}: HTTP {status}")
    return body

def denied(result, label):
    if 200 <= result[0] < 300:
        raise AssertionError(f"{label}: unexpected HTTP {result[0]}")

password = "Local-test-" + uuid.uuid4().hex + "!"
def create_user():
    email = "test-" + uuid.uuid4().hex + "@example.test"
    user = json.loads(ok(request("POST", "/auth/v1/admin/users", service,
        {"email": email, "password": password, "email_confirm": True}), "create user"))
    session = json.loads(ok(request("POST", "/auth/v1/token?grant_type=password", anon,
        {"email": email, "password": password}), "sign in"))
    return user["id"], session["access_token"]

owner, owner_token = create_user()
_, other_token = create_user()
# Use deliberately permissive test policies to prove the restrictive guard
# overrides an older policy. These exist only in the disposable local stack.
print("Local Auth users created")
for bucket in ("listing-images-pending", "avatars-pending", "idea-images"):
    ok(request("POST", "/storage/v1/bucket", service, {"id": bucket, "name": bucket, "public": False}), "create bucket")
    path = "/storage/v1/object/" + bucket + "/" + owner + "/sample.png"
    original = b"synthetic-original"
    ok(request("POST", path, service, original, content_type="image/png"), "seed private object")
    denied(request("GET", "/storage/v1/object/public/" + bucket + "/" + owner + "/sample.png", anon), "public read")
    # These requests must not change the stored bytes, even if an old policy
    # returns an empty success for DELETE.
    request("PUT", path, anon, b"replacement", owner_token, "image/png")
    request("POST", path, anon, b"replacement", owner_token, "image/png", {"x-upsert": "true"})
    request("DELETE", "/storage/v1/object/" + bucket, anon,
        {"prefixes": [owner + "/sample.png"]}, owner_token)
    status, current = request("GET", "/storage/v1/object/authenticated/" + bucket + "/" + owner + "/sample.png", service)
    if status != 200 or current != original:
        raise AssertionError(f"{bucket}: staged bytes changed or disappeared")
    denied(request("GET", "/storage/v1/object/authenticated/" + bucket + "/" + owner + "/sample.png", anon, token=other_token), "other user read")
    print(bucket + ": private and unchanged")
print("Local Auth/Storage guard checks passed")
