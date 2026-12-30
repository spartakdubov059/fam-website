// Isolate each leased task. A failed or ambiguous RPC must not prevent
// unrelated claims from being processed, nor trigger an immediate duplicate.
// Unconfirmed work remains leased until the bounded database recovery path.
/**
 * @param {Array<object>} tasks
 * @param {Function} processTask
 * @param {(code: string) => void} [diagnose]
 */
export async function processClaimedTasks(tasks, processTask, diagnose = () => {}) {
  const counts = { completed: 0, blocked: 0, unsaved: 0 };
  for (const task of tasks) {
    try {
      const result = await processTask(task);
      if (result === "completed" || result === "blocked") counts[result]++;
      else { counts.unsaved++; diagnose("task_result_unconfirmed"); }
    } catch {
      counts.unsaved++;
      diagnose("task_execution_failed");
    }
  }
  return counts;
}

// Claim immediately before execution. Never retry an ambiguous claim here:
// the database lease recovery path owns it if the response was lost.
/**
 * @param {number} limit
 * @param {Function} claim
 * @param {Function} processTask
 * @param {(code: string) => void} [diagnose]
 */
export async function processQueueBatch(limit, claim, processTask, diagnose = () => {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 5) throw Error("invalid_batch_limit");
  const counts = { claimed: 0, completed: 0, blocked: 0, unsaved: 0, queueUnavailable: false };
  const seen = new Set();
  for (let i = 0; i < limit; i++) {
    let rows;
    try { rows = await claim(); } catch {
      counts.queueUnavailable = true; diagnose("claim_failed"); break;
    }
    if (!Array.isArray(rows) || rows.length > 1 || (rows.length === 1 && !rows[0]?.id)) {
      counts.queueUnavailable = true;
      diagnose("claim_invalid");
      break;
    }
    if (!rows.length) break;
    // A repeated claim is ambiguous even if the previous write was unconfirmed.
    // Leave recovery to the lease mechanism instead of executing it twice.
    if (seen.has(rows[0].id)) {
      counts.queueUnavailable = true;
      diagnose("claim_duplicate");
      break;
    }
    seen.add(rows[0].id);
    counts.claimed++;
    const outcome = await processClaimedTasks(rows, processTask, diagnose);
    for (const key of ["completed", "blocked", "unsaved"]) counts[key] += outcome[key];
  }
  return counts;
}

// A partial write failure must be visible to the caller. Completed work is
// already committed; lease recovery, not an immediate retry, owns the rest.
export function workerOutcome({ claimed, completed, blocked, unsaved, ownerTriage, triageUnavailable = false, queueUnavailable = false, supportUnavailable = false }) {
  const counts = [claimed, completed, blocked, unsaved, ownerTriage?.claimed,
    ownerTriage?.plans, ownerTriage?.dispatched, ownerTriage?.clarification, ownerTriage?.unsaved];
  if (counts.some(n => !Number.isSafeInteger(n) || n < 0) ||
      completed + blocked + unsaved !== claimed ||
      ownerTriage.plans + ownerTriage.dispatched + ownerTriage.clarification + ownerTriage.unsaved !== ownerTriage.claimed) {
    return { status: 502, body: { ok: false, error: "invalid_worker_outcome" } };
  }
  const body = { ok: true, claimed, completed, blocked, owner_triage: ownerTriage };
  if (unsaved || ownerTriage.unsaved || triageUnavailable || queueUnavailable || supportUnavailable) {
    return { status: 503, body: { ...body, ok: false, error: "worker_partial_write_failure", unsaved,
      triage_unavailable: triageUnavailable, queue_unavailable: queueUnavailable, support_unavailable: supportUnavailable } };
  }
  return { status: 200, body };
}

// Only an uncertain transport outcome may be retried, once. The SQL endpoint
// verifies an identical committed result under the task lock.
export async function finishTechnicalWithConfirmation(rpc, body) {
  try {
    return await rpc("finish_fam_technical_health_task", body);
  } catch (error) {
    if (error?.message !== "rpc_transport_unconfirmed") throw error;
    return await rpc("finish_fam_technical_health_task", body);
  }
}
