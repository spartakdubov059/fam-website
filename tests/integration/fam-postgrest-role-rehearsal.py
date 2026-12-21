"""Disposable-only PostgREST role and owner RPC contract rehearsal."""
import base64
import hashlib
import hmac
import json
import os
import subprocess
import time
import urllib.error
import urllib.request
import uuid

if (os.environ.get("FAM_DISPOSABLE_DB_TEST") != "1"
        or os.environ.get("PGHOST") not in ("localhost", "127.0.0.1")
        or os.environ.get("PGDATABASE") != "fam_worker_e2e"
        or os.environ.get("PGUSER") != "postgres"):
    raise SystemExit("disposable_database_required")

secret = os.environ.get("FAM_TEST_JWT_SECRET") or base64.urlsafe_b64encode(os.urandom(48)).decode()
rest = "http://127.0.0.1:54826"
container = None
transport = os.environ.get("FAM_TEST_REST_EXEC")

def enc(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()

def token(role, sub=None):
    claims = {"role": role, "exp": int(time.time()) + 600}
    if sub:
        claims["sub"] = sub
    body = enc(b'{"alg":"HS256","typ":"JWT"}') + "." + enc(json.dumps(claims).encode())
    return body + "." + enc(hmac.new(secret.encode(), body.encode(), hashlib.sha256).digest())

def sql(statement):
    command = [os.environ.get("FAM_TEST_PSQL", "psql"), "-X", "-qAt", "-v", "ON_ERROR_STOP=1"]
    p = subprocess.run(command, input=statement.encode(), capture_output=True, timeout=15)
    if p.returncode:
        raise RuntimeError("synthetic_sql_failed")
    return p.stdout.decode().strip()

def rpc(name, jwt, payload):
    if transport:
        p = subprocess.run([transport], input=json.dumps({"name": name, "jwt": jwt, "payload": payload}).encode(),
                           capture_output=True, timeout=10)
        if p.returncode:
            raise RuntimeError("synthetic_transport_failed")
        result = json.loads(p.stdout)
        return result["status"], result["body"]
    request = urllib.request.Request(rest + "/rpc/" + name, data=json.dumps(payload).encode(),
        headers={"Authorization": "Bearer " + jwt, "Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())

def require(condition, code):
    if not condition:
        raise RuntimeError(code)

try:
    if not transport:
        name = "volna-postgrest-" + uuid.uuid4().hex[:12]
        env = dict(os.environ, PGRST_DB_URI="postgresql://postgres:local_test_only@127.0.0.1:5432/fam_worker_e2e",
                   PGRST_DB_SCHEMAS="public", PGRST_DB_ANON_ROLE="anon", PGRST_JWT_SECRET=secret,
                   PGRST_SERVER_HOST="127.0.0.1", PGRST_SERVER_PORT="54826")
        args = ["docker", "run", "-d", "--rm", "--name", name, "--network", "host", "--log-driver", "none"]
        for key in ("PGRST_DB_URI", "PGRST_DB_SCHEMAS", "PGRST_DB_ANON_ROLE", "PGRST_JWT_SECRET",
                    "PGRST_SERVER_HOST", "PGRST_SERVER_PORT"):
            args += ["--env", key]
        p = subprocess.run(args + ["docker.io/postgrest/postgrest:v12.2.3"], env=env, capture_output=True, timeout=90)
        require(p.returncode == 0, "postgrest_start_failed")
        container = name
    service = token("service_role")
    for _ in range(40):
        try:
            status, _ = rpc("get_fam_staff_handoff_evidence", service, {})
            if status == 200:
                break
        except (OSError, ValueError):
            pass
        time.sleep(1)
    else:
        raise RuntimeError("postgrest_not_ready")
    # Match the hosted auth.uid() fallback used by PostgREST's JSON claims.
    sql("""grant usage on schema auth,public to authenticated,service_role,anon;
      create or replace function auth.uid() returns uuid language sql stable as $$
        select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),
          nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$;
      insert into auth.users(id) values ('33333333-3333-4333-8333-333333333333');
      insert into private.fam_owner_authorizations(user_id,enabled)
        values ('33333333-3333-4333-8333-333333333333',true);
      create function public.synthetic_claim_context() returns jsonb language sql stable as $$
        select jsonb_build_object('role',current_user,'legacy',current_setting('request.jwt.claim.role',true)) $$;
      revoke all on function public.synthetic_claim_context() from public;
      grant execute on function public.synthetic_claim_context() to service_role;
      notify pgrst,'reload schema';""")
    time.sleep(2)
    status, context = rpc("synthetic_claim_context", service, {})
    require(status == 200 and context["role"] == "service_role", "role_context_failed")
    owner = token("authenticated", "33333333-3333-4333-8333-333333333333")
    other = token("authenticated", "44444444-4444-4444-8444-444444444444")
    payload = {"p_idempotency_key": str(uuid.uuid4()), "p_scope": "FAM_CURRENT",
               "p_request_text": "Покажи состояние штаба"}
    s, first = rpc("submit_fam_owner_request", owner, payload)
    d, duplicate = rpc("submit_fam_owner_request", owner, payload)
    denied, _ = rpc("submit_fam_owner_request", other, payload)
    require(s == d == 200 and len(first) == len(duplicate) == 1
            and first[0]["request_id"] == duplicate[0]["request_id"]
            and first[0]["inserted"] and not duplicate[0]["inserted"], "idempotency_failed")
    require(denied in (401, 403), "owner_boundary_failed")
    claim_args = {"p_worker_id": "fam-agent-worker-v1", "p_limit": 1, "p_lease_seconds": 60}
    unauthorized, _ = rpc("claim_fam_owner_request_triage", owner, claim_args)
    bad_signature, _ = rpc("claim_fam_owner_request_triage", service + "x", claim_args)
    claimed, rows = rpc("claim_fam_owner_request_triage", service, claim_args)
    require(unauthorized in (401, 403, 404) and bad_signature == 401, "rpc_boundary_failed")
    require(claimed == 200 and len(rows) == 1 and rows[0]["request_id"] == first[0]["request_id"],
            "service_claim_failed")
    print(json.dumps({"success": True, "service_role": True, "legacy_role_present": context["legacy"] is not None,
                      "owner_idempotency": True, "other_owner_denied": True, "invalid_signature_denied": True,
                      "authenticated_claim_denied": True, "service_claim": True}))
finally:
    if container:
        subprocess.run(["docker", "stop", "--time", "5", container], capture_output=True, timeout=15)
