// Pure policy contract for issue #216. No I/O, credentials, queue or deployment.
// State must come from a trusted store, never from a browser or untrusted caller.
// verifyEvidence must authenticate the actor and verify action-specific evidence
// against the full request/round/variant binding. A caller's "approved" flag is not evidence.
const MAX_ROUNDS = 3;
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const DIGEST = /^[a-f0-9]{64}$/;
const SCOPES = new Set(["FAM_CURRENT", "FAM_RU", "SHARED"]);

function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}
function authorize(verifier, binding) {
  requireThat(typeof verifier === "function", "Missing trusted verifier");
  requireThat(verifier(Object.freeze(binding)) === true, "Unverified evidence");
}
function candidateBinding(candidate) {
  requireThat(candidate && ID.test(candidate.id ?? "") &&
    typeof candidate.revision === "string" && SHA.test(candidate.revision) &&
    typeof candidate.artifactDigest === "string" && DIGEST.test(candidate.artifactDigest),
    "Invalid candidate binding");
  return { id: candidate.id, revision: candidate.revision, artifactDigest: candidate.artifactDigest };
}
function equalCandidate(a, b) {
  return !!a && !!b && a.id === b.id && a.revision === b.revision &&
    a.artifactDigest === b.artifactDigest;
}
function freezeState(state) {
  return Object.freeze({
    ...state,
    variants: Object.freeze(state.variants.map((variant) => Object.freeze({ ...variant }))),
    selected: state.selected ? Object.freeze({ ...state.selected }) : null,
  });
}

export function acceptOwnerRequest(input, verifyEvidence) {
  requireThat(input && typeof input.id === "string" && ID.test(input.id) &&
    SCOPES.has(input.scope), "Invalid request");
  authorize(verifyEvidence, { action: "accept", role: "OWNER", requestId: input.id, scope: input.scope });
  return freezeState({ id: input.id, scope: input.scope, round: 1, status: "preparing", variants: [], selected: null });
}

export function advanceOwnerRequest(state, event, verifyEvidence) {
  requireThat(state && event && state.id === event.requestId &&
    state.round === event.round, "Stale request or round");
  const base = { requestId: state.id, scope: state.scope, round: state.round, action: event.action };
  const check = (role, extra = {}) => authorize(verifyEvidence, { ...base, role, ...extra });
  switch (event.action) {
    case "submit_variant": {
      requireThat(state.status === "preparing", "Not preparing variants");
      const candidate = candidateBinding(event.candidate);
      requireThat(state.variants.length < 3 &&
        !state.variants.some(v => v.id === candidate.id || v.artifactDigest === candidate.artifactDigest),
        "Duplicate or excess variant");
      // The verifier must independently validate QA and artifact availability for this exact digest.
      check("QA", candidate);
      return freezeState({ ...state, variants: [...state.variants, candidate] });
    }
    case "present": {
      requireThat(state.status === "preparing" && state.variants.length >= 2, "Need two checked variants");
      check("ARBITER", { variants: Object.freeze(state.variants.map(v => Object.freeze({ ...v }))) });
      return freezeState({ ...state, status: "awaiting_choice" });
    }
    case "select": {
      requireThat(state.status === "awaiting_choice", "Not awaiting choice");
      const candidate = candidateBinding(event.candidate);
      requireThat(state.variants.some(v => equalCandidate(v, candidate)), "Unknown or changed variant");
      check("OWNER", candidate);
      return freezeState({ ...state, selected: candidate, status: "awaiting_release_permission" });
    }
    case "revise": {
      requireThat(["awaiting_choice", "awaiting_release_permission"].includes(state.status), "Cannot revise");
      requireThat(state.round < MAX_ROUNDS, "Revision limit reached; new request required");
      check("OWNER");
      return freezeState({ ...state, round: state.round + 1, status: "preparing", variants: [], selected: null });
    }
    case "reject": {
      requireThat(["awaiting_choice", "awaiting_release_permission"].includes(state.status), "Cannot reject");
      check("OWNER");
      return freezeState({ ...state, status: "rejected", selected: null });
    }
    case "authorize_release": {
      requireThat(state.status === "awaiting_release_permission", "Selection is not release permission");
      const candidate = candidateBinding(event.candidate);
      requireThat(equalCandidate(state.selected, candidate), "Release binding differs from selection");
      // Trusted verifier must check current artifact, exact revision, QA and separate owner permission.
      check("OWNER", candidate);
      return freezeState({ ...state, status: "permission_recorded_not_deployed" });
    }
    default:
      throw new Error("Unsupported action");
  }
}
