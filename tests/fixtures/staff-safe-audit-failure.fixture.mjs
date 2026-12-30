// Synthetic failing test process for the offline audit recovery contract.
import test from "node:test";
import assert from "node:assert/strict";
for (let i=0;i<5;i++) test("synthetic pass "+i,()=>assert.ok(true));
test("synthetic failure",()=>assert.equal(1,2));
