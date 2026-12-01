import { authorizeBossQwenDispatch, authorizeInspectorEnqueue } from "./fam-agent-authority.mjs";

// Executes only the bounded INSPECTOR enqueue → Boss dispatch path.
// Network and credentials stay in the caller; no model or user data enters this module.
export async function runInspectorPipeline({ signal, scope = "FAM_CURRENT", enqueue, dispatch } = {}) {
  if (typeof enqueue !== "function" || typeof dispatch !== "function") {
    throw new Error("Inspector pipeline requires explicit queue and dispatch adapters.");
  }

  const inspectorGate = authorizeInspectorEnqueue(signal, scope);
  if (!inspectorGate.allowed) {
    return Object.freeze({ status: "inspector_denied", reason: inspectorGate.reason });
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
