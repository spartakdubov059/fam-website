import { authorizeBossQwenDispatch, authorizeInspectorEnqueue } from "./fam-agent-authority.mjs";

// Executes only the bounded INSPECTOR enqueue → Boss dispatch path.
// Network and credentials stay in the caller; no model or user data enters this module.
// Conservative preflight on the existing aggregate queue (not an atomic global quota).
// Queued, claimed and running tasks all count; existing tasks remain untouched.
export function checkIntegrationAdmission(queueHealth) {
  const values = ["queued", "claimed", "in_progress"].map(key => queueHealth?.[key]);
  if (values.some(value => !Number.isSafeInteger(value) || value < 0 || value > 10_000_000)) {
    return Object.freeze({ allowed: false, reason: "queue_capacity_unverified" });
  }
  if (values.reduce((sum, value) => sum + value, 0) >= 3) {
    return Object.freeze({ allowed: false, reason: "integration_capacity_reached" });
  }
  return Object.freeze({ allowed: true, reason: "capacity_preflight_passed" });
}

export async function runInspectorPipeline({ signal, scope = "FAM_CURRENT", enqueue, dispatch, readQueueHealth } = {}) {
  if (typeof enqueue !== "function" || typeof dispatch !== "function") {
    throw new Error("Inspector pipeline requires explicit queue and dispatch adapters.");
  }

  const inspectorGate = authorizeInspectorEnqueue(signal, scope);
  if (!inspectorGate.allowed) {
    return Object.freeze({ status: "inspector_denied", reason: inspectorGate.reason });
  }

  // Mandatory fresh capacity read before any enqueue; unknown evidence denies admission.
  let admission;
  try {
    admission = checkIntegrationAdmission(await readQueueHealth());
  } catch {
    admission = { allowed: false, reason: "queue_capacity_unverified" };
  }
  if (!admission.allowed) {
    return Object.freeze({ status: "admission_deferred", reason: admission.reason });
  }

  let queueResult;
  try {
    queueResult = await enqueue(signal);
  } catch {
    return Object.freeze({ status: "queue_response_unverified", reason: "enqueue_unconfirmed" });
  }
  if (!queueResult || typeof queueResult.task_created !== "boolean") {
    return Object.freeze({ status: "queue_response_unverified", reason: "invalid_queue_response" });
  }
  if (!queueResult.task_created) {
    return Object.freeze({ status: "queue_not_created", reason: "no_new_task" });
  }

  const bossGate = authorizeBossQwenDispatch(queueResult, signal.signal_code, scope);
  if (!bossGate.allowed) {
    return Object.freeze({ status: "dispatch_denied", reason: bossGate.reason });
  }

  try {
    await dispatch(Object.freeze({
      task_id: queueResult.task_id,
      signal_code: signal.signal_code,
    }));
    return Object.freeze({ status: "dispatched" });
  } catch {
    // The dispatch may have reached GitHub. Never retry an uncertain request.
    return Object.freeze({ status: "dispatch_unconfirmed", reason: "dispatch_unconfirmed" });
  }
}
