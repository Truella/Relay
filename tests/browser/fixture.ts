import { BrowserJournal, createRelay } from "@relay/core";
import type {
  DispatchRequest,
  Outcome,
  WorkflowEvent,
  WorkflowSnapshot,
} from "@relay/core";
import {
  allowlist,
  fakeAdapter,
  plan,
  success,
  successFor,
  verification,
} from "../support/scheduling.js";

const journal = new BrowserJournal("relay-browser-check");
const ledgerKey = "phase-two-synthetic-ledger";
const ledger = (): DispatchRequest[] =>
  JSON.parse(localStorage.getItem(ledgerKey) ?? "[]");
const adapter = fakeAdapter(
  async (request) => {
    // Synthetic provider ledger. It survives fixture reload independently of Dexie's journal.
    localStorage.setItem(ledgerKey, JSON.stringify([...ledger(), request]));
    if (
      request.operationId === "B" &&
      new URLSearchParams(location.search).has("interrupt")
    ) {
      return new Promise<Outcome>(() => {});
    }
    return successFor(request);
  },
  async ({ originalRequestId }) => {
    const row = ledger().find(
      ({ requestId }) => requestId === originalRequestId,
    );
    return row
      ? success(row.requestId, row.operationId)
      : { status: "unknown", reason: "No fixture receipt" };
  },
);
const relay = createRelay({
  adapter,
  storage: journal,
  executor: journal.executor,
  allowlist,
  verification,
});

let committedA = false;
relay.subscribe(({ type, payload }) => {
  if (
    type === "outcome_recorded" &&
    payload.operationId === "A" &&
    payload.status === "succeeded"
  ) {
    committedA = true;
  }
});

async function checkAtomicRollback() {
  const snapshot = (await journal.load(plan.id))!;
  const events = await journal.readEvents(plan.id);
  const event = { ...events[0]!, sequence: snapshot.lastSequence + 1 };
  const goodEvent = { ...event, id: "new-rolled-back-event" };
  try {
    await journal.commit({
      expectedSequence: snapshot.lastSequence,
      snapshot: { ...snapshot, lastSequence: snapshot.lastSequence + 2 },
      events: [goodEvent, { ...event, sequence: event.sequence + 1 }],
    });
  } catch (error) {
    return {
      name: error instanceof Error ? error.name : "",
      failures:
        error &&
        typeof error === "object" &&
        "failures" in error &&
        Array.isArray(error.failures)
          ? error.failures.map((failure: Error) => failure.name)
          : [],
      events: (await journal.readEvents(plan.id)).length,
      sequence: (await journal.load(plan.id))?.lastSequence,
      expected: snapshot.lastSequence,
    };
  }
  throw new Error("Duplicate event unexpectedly committed");
}

async function checkMigration() {
  const name = "relay-migration-check";
  const existing = (await journal.load(plan.id))!;
  const events = await journal.readEvents(plan.id);
  await new Promise<void>((resolve, reject) => {
    // Dexie represents schema version 1 as native IndexedDB version 10.
    const request = indexedDB.open(name, 10);
    request.onupgradeneeded = () => {
      const snapshots = request.result.createObjectStore("snapshots", {
        keyPath: "workflowId",
      });
      const oldEvents = request.result.createObjectStore("events", {
        keyPath: "id",
      });
      oldEvents.createIndex("workflowId", "workflowId");
      snapshots.put({ workflowId: plan.id, snapshot: existing });
      for (const event of events) oldEvents.add(event);
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      request.result.close();
      resolve();
    };
  });
  const migrated = new BrowserJournal(name);
  try {
    return {
      snapshot: await migrated.load(plan.id),
      events: await migrated.readEvents(plan.id),
    };
  } finally {
    migrated.close();
  }
}

Object.assign(window, {
  fixture: {
    register: () => relay.register(plan),
    start: () => relay.start(plan.id),
    resume: () => relay.resume(plan.id),
    reconcile: () => relay.reconcile(plan.id, "B"),
    snapshot: (): Promise<WorkflowSnapshot | null> =>
      relay.getSnapshot(plan.id),
    events: (): Promise<WorkflowEvent[]> => journal.readEvents(plan.id),
    ledger,
    readyToInterrupt: () =>
      committedA && ledger().some(({ operationId }) => operationId === "B"),
    checkAtomicRollback,
    checkMigration,
  },
});
