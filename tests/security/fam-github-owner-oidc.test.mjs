import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as signBytes } from "node:crypto";
import { verifyGitHubOwnerIdentity } from "../../scripts/fam-github-owner-oidc.mjs";

const now = 1_800_000_000;
const repository = "spartakdubov059/fam-website";
const repositoryId = "1417145716";
const repositoryOwnerId = "341986326";
const actor = "spartakdubov059";
const actorId = "341986326";
const workflowRef = `${repository}/.github/workflows/fam-owner-intake.yml@refs/heads/main`;
const audience = "fam-owner-intake";
const keyId = "synthetic-test-key";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: keyId, use: "sig", alg: "RS256" };

function b64(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function makeToken(overrides = {}, headerOverrides = {}) {
  const header = { alg: "RS256", typ: "JWT", kid: keyId, ...headerOverrides };
  const claims = {
    iss: "https://token.actions.githubusercontent.com",
    aud: audience,
    sub: `repo:spartakdubov059@${repositoryOwnerId}/fam-website@${repositoryId}:ref:refs/heads/main`,
    repository,
    repository_id: repositoryId,
    repository_owner: "spartakdubov059",
    repository_owner_id: repositoryOwnerId,
    actor,
    actor_id: actorId,
    event_name: "workflow_dispatch",
    ref: "refs/heads/main",
    workflow_ref: workflowRef,
    run_id: "123456789012345",
    run_attempt: "1",
    sha: "a".repeat(40),
    workflow_sha: "a".repeat(40),
    iat: now - 60,
    exp: now + 240,
    ...overrides,
  };
  const input = `${b64(header)}.${b64(claims)}`;
  return `${input}.${signBytes("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url")}`;
}

const fetchKeys = (keys = [jwk]) => async (url, options) => {
  assert.equal(url, "https://token.actions.githubusercontent.com/.well-known/jwks");
  assert.equal(options.redirect, "error");
  assert.ok(options.signal);
  return { ok: true, json: async () => ({ keys }) };
};

const verify = (token, extras = {}) => verifyGitHubOwnerIdentity({
  token,
  expectedRepository: repository,
  expectedRepositoryId: repositoryId,
  expectedRepositoryOwnerId: repositoryOwnerId,
  expectedOwnerLogin: actor,
  expectedOwnerId: actorId,
  expectedWorkflowRef: workflowRef,
  expectedAudience: audience,
  nowSeconds: now,
  fetchImpl: fetchKeys(),
  ...extras,
});

test("accepts only a valid, short-lived owner run from the pinned workflow on main", async () => {
  const result = await verify(makeToken());
  assert.deepEqual(result, {
    authenticated: true,
    code: "owner_identity_verified",
    actor,
    repository,
    workflowRef,
    runId: "123456789012345",
    runAttempt: "1",
    sha: "a".repeat(40),
  });
  assert.ok(Object.isFrozen(result));
  assert.equal(JSON.stringify(result).includes(makeToken()), false);
});

test("accepts customized subject formats while directly pinning immutable repository and run claims", async () => {
  assert.equal((await verify(makeToken({ sub: "repo:customized-subject:workflow_ref:strict" }))).authenticated, true);
});

test("rejects malformed or oversized tokens before network access", async () => {
  let fetched = false;
  const fetchImpl = async () => { fetched = true; throw new Error("must not fetch"); };
  assert.equal((await verify("not-a-jwt", { fetchImpl })).code, "malformed_token");
  assert.equal((await verify("x".repeat(16_385), { fetchImpl })).code, "invalid_verifier_configuration");
  assert.equal(fetched, false);
});

test("fails closed when the identity provider or signing key cannot be verified", async () => {
  assert.equal((await verify(makeToken(), { fetchImpl: async () => { throw new Error("offline"); } })).code,
    "identity_provider_unavailable");
  assert.equal((await verify(makeToken(), { fetchImpl: fetchKeys([]) })).code, "identity_key_not_found");
  assert.equal((await verify(makeToken(), { fetchImpl: fetchKeys([jwk, { ...jwk }]) })).code,
    "identity_key_not_found");
});

test("rejects signature, algorithm and key-type substitution", async () => {
  const token = makeToken();
  const [header, payload, signature] = token.split(".");
  const forged = `${header}.${b64({ ...JSON.parse(Buffer.from(payload, "base64url")), actor: "someone-else" })}.${signature}`;
  assert.equal((await verify(forged)).code, "invalid_token_signature");
  assert.equal((await verify(makeToken({}, { alg: "none" }))).code, "malformed_token");
  assert.equal((await verify(makeToken(), { fetchImpl: fetchKeys([{ ...jwk, kty: "EC" }]) })).code,
    "invalid_identity_key");
});

test("rejects wrong actor, repository, branch, event, workflow or run metadata", async () => {
  for (const claims of [
    { actor: "other-user" },
    { repository: "other/repo" },
    { repository_id: "999" },
    { repository_owner: "other" },
    { repository_owner_id: "999" },
    { actor_id: "999" },
    { ref: "refs/heads/feature" },
    { sub: "" },
    { event_name: "push" },
    { workflow_ref: `${repository}/.github/workflows/other.yml@refs/heads/main` },
    { run_id: "0" },
    { run_attempt: "not-a-number" },
    { sha: "not-a-sha" },
    { workflow_sha: "b".repeat(40) },
  ]) assert.equal((await verify(makeToken(claims))).code, "owner_run_claims_invalid");
});

test("rejects wrong audience, issuer, expired, future or excessively long-lived tokens", async () => {
  for (const claims of [
    { aud: "other-audience" },
    { iss: "https://attacker.invalid" },
    { exp: now },
    { iat: now + 31 },
    { iat: now - 601, exp: now + 300 },
    { nbf: now + 31 },
  ]) assert.equal((await verify(makeToken(claims))).code, "token_time_or_issuer_invalid");
});

test("does not trust caller-controlled expected values when verifier configuration is invalid", async () => {
  assert.equal((await verify(makeToken(), { expectedOwnerLogin: "not a valid login!" })).code,
    "invalid_verifier_configuration");
  assert.equal((await verify(makeToken(), { expectedRepositoryId: "0" })).code,
    "invalid_verifier_configuration");
  assert.equal((await verify(makeToken(), { expectedWorkflowRef: `${repository}/.github/workflows/other.yml@refs/heads/feature` })).code,
    "invalid_verifier_configuration");
});
