import assert from "node:assert/strict";
import { createRelay } from "@relay/core";
import { NSDEPLOY_REVISION } from "@relay/agentic-web";

// A one-action fixture for checking the packaged SDK. The Playground uses the
// official nsDeploy runtime, its confirmation dialog, and provider services.
let snapshot = null;
const origin = "https://fixture.example";
const relay = createRelay({
  allowlist: [
    {
      providerOrigin: origin,
      action: "reserve",
      input: {},
      output: { confirmed: "boolean" },
    },
  ],
  storage: {
    async load() {
      return structuredClone(snapshot);
    },
    async commit(change) {
      if ((snapshot?.lastSequence ?? null) !== change.expectedSequence)
        return "conflict";
      snapshot = structuredClone(change.snapshot);
      return "committed";
    },
  },
  // This fixture runs once in a single Node process.
  executor: {
    async run(_workflowId, execute) {
      return execute();
    },
  },
  adapter: {
    async dispatch({ requestId }) {
      return {
        status: "succeeded",
        output: { confirmed: true },
        receipt: { requestId, receiptId: "synthetic-receipt", evidence: {} },
      };
    },
    async verify() {
      return {
        status: "unknown",
        reason: "Verification is outside this fixture",
      };
    },
    async compensate() {
      return {
        status: "denied",
        reason: "Compensation is outside this fixture",
      };
    },
  },
});
const events = [];
relay.subscribe((event) => events.push(event.type));
await relay.register({
  id: "quickstart",
  revision: 0,
  constraints: { maxConcurrency: 1 },
  operations: [
    {
      id: "example",
      providerOrigin: origin,
      action: "reserve",
      input: {},
      dependsOn: [],
      bindings: {},
    },
  ],
});
const finished = await relay.start("quickstart");
assert.equal(finished.status, "completed");
assert.deepEqual(events, [
  "workflow_registered",
  "dispatch_intended",
  "outcome_recorded",
]);
console.log(
  "Packaged Relay SDK verified with nsDeploy pin " + NSDEPLOY_REVISION,
);
console.log(events.join(" → "));
