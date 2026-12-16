import test from "node:test";
import assert from "node:assert/strict";
import { coordinateOwnerDispatch } from "../../scripts/fam-agent-governance.mjs";
import { reserveOwnerDispatch } from "../../scripts/fam-governance-bridge.mjs";

const config = { bridgeUrl: "https://example.invalid", bridgeToken: "synthetic-token" };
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
