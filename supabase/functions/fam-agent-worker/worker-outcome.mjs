// A partial write failure must be visible to the caller. Completed work is
// already committed; lease recovery, not an immediate retry, owns the rest.
export function workerOutcome({ claimed, completed, blocked, unsaved, ownerTriage, triageUnavailable = false }) {
  const counts = [claimed, completed, blocked, unsaved, ownerTriage?.claimed,
    ownerTriage?.plans, ownerTriage?.dispatched, ownerTriage?.clarification, ownerTriage?.unsaved];
  if (counts.some(n => !Number.isSafeInteger(n) || n < 0) ||
      completed + blocked + unsaved !== claimed ||
      ownerTriage.plans + ownerTriage.dispatched + ownerTriage.clarification + ownerTriage.unsaved !== ownerTriage.claimed) {
    return { status: 502, body: { ok: false, error: "invalid_worker_outcome" } };
  }
  const body = { ok: true, claimed, completed, blocked, owner_triage: ownerTriage };
  if (unsaved || ownerTriage.unsaved || triageUnavailable) {
    return { status: 503, body: { ...body, ok: false, error: "worker_partial_write_failure", unsaved,
      triage_unavailable: triageUnavailable } };
  }
  return { status: 200, body };
}
