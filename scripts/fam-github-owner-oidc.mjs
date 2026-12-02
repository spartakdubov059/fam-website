// Verify the GitHub Actions identity token used by the owner-request intake.
// Expected repository, actor, audience and workflow must be pinned by the
// trusted caller; never derive them from the request body.
import { createPublicKey, verify as verifySignature } from "node:crypto";

const GITHUB_ISSUER = "https://token.actions.githubusercontent.com";
const GITHUB_JWKS_URL = `${GITHUB_ISSUER}/.well-known/jwks`;
const TOKEN_MAX_LENGTH = 16_384;
const CLOCK_SKEW_SECONDS = 30;
const TOKEN_MAX_AGE_SECONDS = 600;
const SHA = /^[a-f0-9]{40}$/i;

const deny = (code) => Object.freeze({ authenticated: false, code });

function decodeSegment(segment) {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

function isPositiveIntegerString(value) {
  return typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value);
}

function isPinnedWorkflowRef(value, repository) {
  if (typeof value !== "string") return false;
  const prefix = `${repository}/.github/workflows/`;
  return value.startsWith(prefix) && /^[A-Za-z0-9_.-]+\.ya?ml@refs\/heads\/main$/.test(value.slice(prefix.length));
}

/**
 * Verifies an OIDC token minted for a GitHub Actions run. Network access is
 * limited to GitHub's fixed JWKS endpoint; callers may inject fetch for tests.
 * This only verifies identity. It does not validate or persist task text.
 */
export async function verifyGitHubOwnerIdentity({
  token,
  expectedRepository,
  expectedRepositoryId,
  expectedRepositoryOwnerId,
  expectedOwnerLogin,
  expectedOwnerId,
  expectedWorkflowRef,
  expectedAudience,
  nowSeconds = Math.floor(Date.now() / 1000),
  fetchImpl = globalThis.fetch,
} = {}) {
  if (
    typeof token !== "string" || token.length === 0 || token.length > TOKEN_MAX_LENGTH ||
    typeof expectedRepository !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(expectedRepository) ||
    !isPositiveIntegerString(expectedRepositoryId) || !isPositiveIntegerString(expectedRepositoryOwnerId) ||
    typeof expectedOwnerLogin !== "string" || !/^[A-Za-z0-9-]{1,39}$/.test(expectedOwnerLogin) ||
    !isPositiveIntegerString(expectedOwnerId) ||
    !isPinnedWorkflowRef(expectedWorkflowRef, expectedRepository) ||
    typeof expectedAudience !== "string" || expectedAudience.length < 8 || expectedAudience.length > 200 ||
    !Number.isSafeInteger(nowSeconds) || typeof fetchImpl !== "function"
  ) return deny("invalid_verifier_configuration");

  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => part.length === 0)) return deny("malformed_token");
  const header = decodeSegment(parts[0]);
  const claims = decodeSegment(parts[1]);
  if (!header || !claims || header.alg !== "RS256" || typeof header.kid !== "string" || header.kid.length > 256)
    return deny("malformed_token");

  let jwks;
  try {
    const response = await fetchImpl(GITHUB_JWKS_URL, {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    if (!response?.ok) return deny("identity_provider_unavailable");
    jwks = await response.json();
  } catch {
    return deny("identity_provider_unavailable");
  }
  if (!jwks || !Array.isArray(jwks.keys) || jwks.keys.length > 100) return deny("invalid_identity_keys");
  const matches = jwks.keys.filter((key) => key?.kid === header.kid);
  if (matches.length !== 1) return deny("identity_key_not_found");
  const jwk = matches[0];
  if (jwk.kty !== "RSA" || (jwk.use && jwk.use !== "sig") || (jwk.alg && jwk.alg !== "RS256"))
    return deny("invalid_identity_key");

  let signatureValid = false;
  try {
    const key = createPublicKey({ key: jwk, format: "jwk" });
    signatureValid = verifySignature(
      "RSA-SHA256",
      Buffer.from(`${parts[0]}.${parts[1]}`),
      key,
      Buffer.from(parts[2], "base64url"),
    );
  } catch {
    return deny("invalid_identity_key");
  }
  if (!signatureValid) return deny("invalid_token_signature");

  const audienceMatches = claims.aud === expectedAudience ||
    (Array.isArray(claims.aud) && claims.aud.length === 1 && claims.aud[0] === expectedAudience);
  const issuedAt = claims.iat;
  const expiresAt = claims.exp;
  if (
    claims.iss !== GITHUB_ISSUER || !audienceMatches ||
    typeof issuedAt !== "number" || !Number.isSafeInteger(issuedAt) ||
    typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt) ||
    issuedAt > nowSeconds + CLOCK_SKEW_SECONDS || expiresAt <= nowSeconds ||
    expiresAt <= issuedAt || expiresAt - issuedAt > TOKEN_MAX_AGE_SECONDS ||
    (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > nowSeconds + CLOCK_SKEW_SECONDS))
  ) return deny("token_time_or_issuer_invalid");

  const [repositoryOwner] = expectedRepository.split("/");
  const immutableSubject = `repo:${repositoryOwner}@${expectedRepositoryOwnerId}/${expectedRepository.split("/")[1]}@${expectedRepositoryId}:ref:refs/heads/main`;
  const legacySubject = `repo:${expectedRepository}:ref:refs/heads/main`;
  if (
    claims.repository !== expectedRepository || claims.repository_owner !== repositoryOwner ||
    claims.repository_id !== expectedRepositoryId || claims.repository_owner_id !== expectedRepositoryOwnerId ||
    claims.actor !== expectedOwnerLogin || claims.actor_id !== expectedOwnerId || claims.event_name !== "workflow_dispatch" ||
    claims.ref !== "refs/heads/main" || ![legacySubject, immutableSubject].includes(claims.sub) ||
    claims.workflow_ref !== expectedWorkflowRef || !isPositiveIntegerString(claims.run_id) ||
    !isPositiveIntegerString(claims.run_attempt) || typeof claims.sha !== "string" || !SHA.test(claims.sha)
  ) return deny("owner_run_claims_invalid");

  return Object.freeze({
    authenticated: true,
    code: "owner_identity_verified",
    actor: claims.actor,
    repository: claims.repository,
    workflowRef: claims.workflow_ref,
    runId: claims.run_id,
    runAttempt: claims.run_attempt,
    sha: claims.sha.toLowerCase(),
  });
}
