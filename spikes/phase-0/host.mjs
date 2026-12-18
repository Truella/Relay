import { ActionRegistry, boot } from "/runtime/index.js";
import { registerRemoteActions, reviewActions } from "/runtime/action-transport.js";

const { engine } = await boot("#app");
const provider = new URLSearchParams(location.search).get("provider");
const adapter = new ActionRegistry();
const scope = { base: provider, network: "provider-actions" };
const key = "relay-phase-zero";
const read = () => JSON.parse(localStorage.getItem(key) || "{}");
const save = (operation, state) => localStorage.setItem(key, JSON.stringify({ ...read(), [operation]: state }));

async function loadAdapter() {
  const decision = await engine.requestConsent({
    kind: "network", peerOrigin: new URL(provider).host, peerLabel: "Synthetic provider actions",
    requestText: "Discover the protected reservation and status capabilities",
    est: { totalTokens: 0, costText: "$0.00 (mock)" },
  });
  if (decision === "decline") throw new Error("Provider contact declined");
  const manifest = await (await fetch(provider + "/agent-manifest.json")).json();
  await registerRemoteActions(adapter, scope, manifest);
}

function invoke(name, args, invocationId) {
  const { ref } = adapter.catalog(scope).find(action => action.name === name);
  const plan = adapter.prepare({ kind: "action", action: ref, arguments: args });
  return adapter.execute(plan, reviewActions, invocationId);
}

async function executeReservation(operation, variant) {
  const states = read();
  const previous = states[operation];
  if (previous && !(operation === "B" && previous.state === "failed" && variant === "alternate")) {
    throw new Error("Operation already has an attempt");
  }
  if (operation === "C" && !["A", "B"].every(id => states[id]?.state === "succeeded")) return "blocked";
  const args = { operation, variant };
  if (operation === "C") {
    args.arrival = states.A.receipt.arrival;
    args.address = states.B.receipt.address;
  }
  const attempt = crypto.randomUUID();
  const requestId = attempt + ":0"; // Single-entry ActionRegistry plan uses invocation ID plus index.
  save(operation, { state: "running", requestId });
  const [receipt] = await invoke("reserve", args, attempt) || [];
  if (receipt && receipt.requestId !== requestId) throw new Error("Unexpected correlation ID");
  let state = "unknown";
  if (!receipt) state = "denied";
  else if (receipt.status === "succeeded") {
    if (receipt.result.outcome === "rejected") state = "failed";
    else if (receipt.result.outcome === "confirmed" && receipt.result.requestId === requestId &&
        receipt.result.operation === operation && receipt.result.reservationId &&
        (operation !== "A" || receipt.result.arrival) && (operation !== "B" || receipt.result.address)) {
      state = "succeeded";
    }
  }
  save(operation, { state, requestId, receipt: receipt?.result, error: receipt?.error });
  return state;
}

async function verify(operation) {
  const prior = read()[operation];
  if (!["running", "unknown"].includes(prior?.state)) throw new Error("No uncertainty to reconcile");
  save(operation, { ...prior, state: "unknown" });
  const [receipt] = await invoke("status", { requestId: prior.requestId }, crypto.randomUUID()) || [];
  if (receipt?.status === "succeeded" && receipt.result.outcome === "confirmed" &&
      receipt.result.requestId === prior.requestId && receipt.result.operation === operation) {
    save(operation, { state: "succeeded", requestId: prior.requestId, receipt: receipt.result });
  }
  return read()[operation];
}

function dispatch(operation) {
  return executeReservation(operation, "original");
}

let acceptedReplacement;
async function recover() {
  const states = read();
  if (states.A?.state !== "succeeded" || states.B?.state !== "failed" || states.C) {
    throw new Error("Unexpected recovery state");
  }
  const event = { type: "recovery_required", revision: 0, failed: "B",
    reason: states.B.receipt.reason, preserved: ["A"], blocked: ["C"], alternatives: ["alternate"] };
  const result = await engine.runTurn(JSON.stringify(event));
  const proposal = JSON.parse(result.text);
  if (proposal.replace !== "B" || proposal.variant !== "alternate" || proposal.revision !== event.revision) {
    throw new Error("Unsupported recovery proposal");
  }
  acceptedReplacement = { failedRequestId: states.B.requestId, proposal };
  return { event, proposal };
}

function resume() {
  const failed = read().B;
  if (!acceptedReplacement || failed?.requestId !== acceptedReplacement.failedRequestId) {
    throw new Error("No accepted replacement for this attempt");
  }
  return executeReservation(acceptedReplacement.proposal.replace, acceptedReplacement.proposal.variant);
}

window.spike = { engine, loadAdapter, dispatch, read, verify, recover, resume };
