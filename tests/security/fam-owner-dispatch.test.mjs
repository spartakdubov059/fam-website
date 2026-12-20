import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { coordinateOwnerDispatch, coordinateStaffDispatch } from "../../scripts/fam-agent-governance.mjs";
import { reserveOwnerDispatch } from "../../scripts/fam-governance-bridge.mjs";

const config = { bridgeUrl: "https://example.invalid", bridgeToken: "synthetic-token" };
test("queue pickup is periodic and model setup remains gated by a successful claim", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/fam-codex-developer.yml", import.meta.url), "utf8");
  assert.match(workflow, /cron: "15 \* \* \* \*"/);
  assert.ok(workflow.indexOf("fam-agent-bridge.mjs claim") < workflow.indexOf("Скачать бесплатную модель"));
  assert.match(workflow, /steps\.coder-queue\.outputs\.claimed == 'true'/);
});
test("staff prioritizes owner work and never dispatches twice", async () => {
  const calls = [];
  await coordinateStaffDispatch({ ...config, automaticQwenApproved: true, scheduled: true, ownerEnabled: true,
    signals: [{ signal_code: "ci_workflow_failure", event_id: "github:123:ci_workflow_failure", occurrences: 1 }],
    reserveOwner: async () => { calls.push("owner"); return true; },
    reserveInspector: async () => { calls.push("inspector"); return true; },
    enqueue: async () => { calls.push("enqueue"); return { task_created: false, reason: "coder_task_already_active" }; },
    dispatch: async () => { calls.push("dispatch"); },
  });
  assert.deepEqual(calls, ["owner", "dispatch", "enqueue"]);
});
test("uncertain owner reservation suppresses inspector dispatch", async () => {
  let dispatches = 0, inspectorReservations = 0;
  await coordinateStaffDispatch({ ...config, automaticQwenApproved: true, scheduled: true, ownerEnabled: true,
    reserveOwner: async () => { throw Error("private"); },
    reserveInspector: async () => { inspectorReservations++; return true; },
    dispatch: async () => { dispatches++; },
  });
  assert.equal(dispatches, 0);
  assert.equal(inspectorReservations, 0);
});
test("inspector can dispatch when no owner reservation exists", async () => {
  let dispatches = 0;
  await coordinateStaffDispatch({ ...config, automaticQwenApproved: true, scheduled: true, ownerEnabled: true,
    reserveOwner: async () => false, reserveInspector: async () => true,
    dispatch: async () => { dispatches++; },
  });
  assert.equal(dispatches, 1);
});
test("synthetic cycles do not reserve owner work", async () => {
  let dispatches = 0;
  await coordinateStaffDispatch({ ...config, automaticQwenApproved: true, scheduled: true, ownerEnabled: true, synthetic: true,
    reserveOwner: async () => assert.fail("owner reservation"),
    reserveInspector: async () => true, dispatch: async () => { dispatches++; },
  });
  assert.equal(dispatches, 1);
});
test("owner dispatch requires a confirmed reservation and never retries ambiguous dispatch", async () => {
  let dispatches = 0;
  const dispatch = async () => { dispatches++; throw Error("synthetic private detail"); };
  for (const reserve of [async () => false, async () => { throw Error("private"); }]) {
    const result = await coordinateOwnerDispatch({ ...config, reserve, dispatch });
    assert.doesNotMatch(result, /private/);
  }
  assert.equal(dispatches, 0);
  const result = await coordinateOwnerDispatch({ ...config, reserve: async () => true, dispatch });
  assert.equal(dispatches, 1);
  assert.match(result, /повтор запрещён/);
});
test("owner bridge sends no task contents and rejects malformed reservations", async () => {
  const request = async (_url, init) => {
    assert.deepEqual(JSON.parse(init.body), { action: "reserve_owner_dispatch" });
    return { ok: true, json: async () => ({ ok: true, reserved: true }) };
  };
  assert.equal(await reserveOwnerDispatch({ url: config.bridgeUrl, token: config.bridgeToken, fetchImpl: request }), true);
  await assert.rejects(() => reserveOwnerDispatch({
    url: config.bridgeUrl, token: config.bridgeToken,
    fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true, reserved: "true" }) }),
  }));
});

test("unapproved automatic Qwen never reserves, enqueues or dispatches", async () => {
  const unexpected = async () => assert.fail("unapproved side effect");
  for (const approval of [undefined, false, "true", 1]) {
    const result = await coordinateStaffDispatch({ ...config, automaticQwenApproved: approval,
      scheduled: true, ownerEnabled: true, signals: [{ signal_code: "ci_workflow_failure" }],
      reserveOwner: unexpected, reserveInspector: unexpected, enqueue: unexpected, dispatch: unexpected });
    assert.match(result.owner, /не согласован/);
    assert.match(result.inspector, /не согласован/);
  }
});
test("model workflow requires opt-in or an explicitly confirmed owner experiment", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/fam-codex-developer.yml", import.meta.url), "utf8");
  const governance = readFileSync(new URL("../../.github/workflows/fam-agent-governance.yml", import.meta.url), "utf8");
  assert.match(workflow, /default: false/);
  assert.match(workflow, /vars\.FAM_QWEN_AUTONOMY_APPROVED == 'true'/);
  assert.match(workflow, /github\.event_name == 'workflow_dispatch' && github\.actor == 'spartakdubov059'/);
  assert.match(workflow, /inputs\.confirm_experimental_qwen == true/);
  assert.match(governance, /FAM_QWEN_AUTONOMY_APPROVED: \$\{\{ vars\.FAM_QWEN_AUTONOMY_APPROVED \}\}/);
});
