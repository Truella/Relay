import { expect, it, vi } from "vitest";
import { createRelay, InvalidPlanError, WorkflowBusyError } from "@relay/core";
import type {
  DispatchRequest,
  Outcome,
  StorageCommit,
  WorkflowEvent,
} from "@relay/core";
import { memoryStorage } from "./support/memory.js";
import {
  allowlist,
  fakeAdapter,
  memoryLock,
  plan,
  success,
  successFor,
  verification,
} from "./support/scheduling.js";

it("V07: journals independent intents before overlapping writes, then binds verified outputs", async () => {
  const storage = memoryStorage();
  const pending = new Map<
    string,
    { request: DispatchRequest; resolve: (outcome: Outcome) => void }
  >();
  const dispatch = vi.fn(async (request: DispatchRequest) => {
    const saved = await storage.load(plan.id);
    const attempt = saved?.attempts.find(({ id }) => id === request.attemptId);
    expect(attempt?.requestId).toBe(request.requestId);
    expect(attempt?.intendedAt).toBeDefined();
    expect(
      saved?.operations.find(
        ({ operation }) => operation.id === request.operationId,
      )?.state,
    ).toBe("running");
    return new Promise<Outcome>((resolve) =>
      pending.set(request.operationId, { request, resolve }),
    );
  });
  const relay = createRelay({
    adapter: fakeAdapter(dispatch),
    storage,
    executor: memoryLock(),
    allowlist,
  });
  const events: WorkflowEvent[] = [];
  relay.subscribe(() => {
    throw new Error("Observer failure");
  });
  const unsubscribe = relay.subscribe((event) => events.push(event));
  await relay.register(plan);
  const running = relay.start(plan.id);
  await vi.waitFor(() => expect([...pending.keys()]).toEqual(["A", "B"]));
  const inFlight = await relay.getSnapshot(plan.id);
  expect(
    inFlight?.operations.filter(({ state }) => state === "running"),
  ).toHaveLength(2);
  expect(inFlight?.plan.constraints.budgetMinor).toBe(100);
  expect(
    inFlight?.operations.reduce(
      (sum, { operation }) => sum + operation.cost!.amountMinor,
      0,
    ),
  ).toBe(100);
  const first = pending.get("A")!;
  first.resolve(successFor(first.request));
  await vi.waitFor(async () =>
    expect(
      (await storage.load(plan.id))?.operations.find(
        ({ operation }) => operation.id === "A",
      )?.state,
    ).toBe("succeeded"),
  );
  expect(dispatch).toHaveBeenCalledTimes(2);
  const second = pending.get("B")!;
  second.resolve(successFor(second.request));
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(3));
  const third = pending.get("C")!;
  expect(third.request.input).toEqual({ a: "A", b: "B" });
  third.resolve(successFor(third.request));
  const complete = await running;
  expect(complete.status).toBe("completed");
  expect(complete.attempts.every(({ dispatchedAt }) => dispatchedAt)).toBe(
    true,
  );
  expect(events.map(({ sequence }) => sequence)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  unsubscribe();
  await relay.resume(plan.id);
  expect(dispatch).toHaveBeenCalledTimes(3);
});

it("V07: enforces a smaller concurrency limit and rejects over-budget plans at registration", async () => {
  let active = 0;
  let peak = 0;
  const dispatch = vi.fn(async (request: DispatchRequest) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    return successFor(request);
  });
  const relay = createRelay({
    adapter: fakeAdapter(dispatch),
    storage: memoryStorage(),
    executor: memoryLock(),
    allowlist,
  });
  await expect(
    relay.register({
      ...plan,
      constraints: { ...plan.constraints, budgetMinor: 99 },
    }),
  ).rejects.toBeInstanceOf(InvalidPlanError);
  expect(dispatch).not.toHaveBeenCalled();
  await relay.register({
    ...plan,
    constraints: { ...plan.constraints, maxConcurrency: 1 },
  });
  expect((await relay.start(plan.id)).status).toBe("completed");
  expect(peak).toBe(1);
});

it("V09: rejects concurrent starts and keeps the lock while dispatched work settles", async () => {
  const storage = memoryStorage();
  let settle!: () => void;
  const pending = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const dispatch = vi.fn(async (request: DispatchRequest) => {
    await pending;
    return successFor(request);
  });
  const relay = createRelay({
    adapter: fakeAdapter(dispatch),
    storage,
    executor: memoryLock(),
    allowlist,
  });
  const stop = new AbortController();
  await relay.register(plan);
  const execution = relay.start(plan.id, stop.signal);
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
  await expect(relay.resume(plan.id)).rejects.toBeInstanceOf(WorkflowBusyError);
  stop.abort();
  await vi.waitFor(async () => {
    expect(
      (await relay.getSnapshot(plan.id))?.operations.map(({ state }) => state),
    ).toEqual(["cancelled", "running", "running"]);
  });
  settle();
  const final = await execution;
  expect(final.operations.map(({ state }) => state)).toEqual([
    "cancelled",
    "succeeded",
    "succeeded",
  ]);
  expect(dispatch).toHaveBeenCalledTimes(2);
  await relay.resume(plan.id);
  expect(dispatch).toHaveBeenCalledTimes(2);
});

it("V09: a failed intent commit causes zero adapter calls", async () => {
  const storage = memoryStorage();
  const commit = storage.commit;
  storage.commit = async (change: StorageCommit) => {
    if (change.events.some(({ type }) => type === "dispatch_intended"))
      throw new Error("disk unavailable");
    return commit(change);
  };
  const dispatch = vi.fn(async (request: DispatchRequest) =>
    successFor(request),
  );
  const relay = createRelay({
    adapter: fakeAdapter(dispatch),
    storage,
    executor: memoryLock(),
    allowlist,
  });
  await relay.register(plan);
  await expect(relay.start(plan.id)).rejects.toThrow("disk unavailable");
  expect(dispatch).not.toHaveBeenCalled();
  expect((await storage.load(plan.id))?.attempts).toEqual([]);
});

it("preserves uncertainty on adapter error, invalid output, and refused verification", async () => {
  const dispatch = vi.fn(async (request: DispatchRequest) => {
    if (request.operationId === "A") throw new Error("lost response");
    return success("wrong id", "B");
  });
  const verify = vi.fn(
    async () => ({ status: "denied", reason: "declined" }) as const,
  );
  const relay = createRelay({
    adapter: fakeAdapter(dispatch, verify),
    storage: memoryStorage(),
    executor: memoryLock(),
    allowlist,
    verification,
  });
  await relay.register(plan);
  const interrupted = await relay.start(plan.id);
  expect(interrupted.operations.map(({ state }) => state)).toEqual([
    "blocked",
    "unknown",
    "unknown",
  ]);
  const reconciled = await relay.reconcile(plan.id, "B");
  expect(reconciled.operations.map(({ state }) => state)).toEqual([
    "blocked",
    "unknown",
    "unknown",
  ]);
  expect(verify).toHaveBeenCalledWith(
    expect.objectContaining({
      originalRequestId: interrupted.attempts.find(
        ({ operationId }) => operationId === "B",
      )?.requestId,
    }),
  );
  await relay.resume(plan.id);
  expect(dispatch).toHaveBeenCalledTimes(2);
});

it("blocks dependents when a correlated receipt has invalid output", async () => {
  const dispatch = vi.fn(
    async (request: DispatchRequest): Promise<Outcome> => ({
      status: "succeeded",
      receipt: {
        requestId: request.requestId,
        receiptId: "receipt",
        evidence: {},
      },
      output: { value: 12 },
    }),
  );
  const relay = createRelay({
    adapter: fakeAdapter(dispatch),
    storage: memoryStorage(),
    executor: memoryLock(),
    allowlist,
  });
  await relay.register(plan);
  const result = await relay.start(plan.id);
  expect(result.operations.map(({ state }) => state)).toEqual([
    "blocked",
    "unknown",
    "unknown",
  ]);
  expect(dispatch).toHaveBeenCalledTimes(2);
});

it("does not dispatch if cancelled while the durable claim is committing", async () => {
  const storage = memoryStorage();
  const commit = storage.commit;
  const stop = new AbortController();
  storage.commit = async (change) => {
    const result = await commit(change);
    if (change.events.some(({ type }) => type === "dispatch_intended"))
      stop.abort();
    return result;
  };
  const dispatch = vi.fn(async (request: DispatchRequest) =>
    successFor(request),
  );
  const relay = createRelay({
    adapter: fakeAdapter(dispatch),
    storage,
    executor: memoryLock(),
    allowlist,
  });
  await relay.register(plan);
  expect(
    (await relay.start(plan.id, stop.signal)).operations.map(
      ({ state }) => state,
    ),
  ).toEqual(["cancelled", "cancelled", "cancelled"]);
  expect(dispatch).not.toHaveBeenCalled();
});

it("restores intent as unknown after an outcome commit fails and never repeats the write", async () => {
  const storage = memoryStorage();
  const initialCommit = storage.commit;
  let rejectNextOutcome = true;
  storage.commit = async (change) => {
    if (
      rejectNextOutcome &&
      change.events.some(({ type }) => type === "outcome_recorded")
    ) {
      rejectNextOutcome = false;
      throw new Error("outcome could not be persisted");
    }
    return initialCommit(change);
  };
  const dispatch = vi.fn(async (request: DispatchRequest) =>
    successFor(request),
  );
  const relay = createRelay({
    adapter: fakeAdapter(dispatch),
    storage,
    executor: memoryLock(),
    allowlist,
  });
  await relay.register(plan);
  await expect(relay.start(plan.id)).rejects.toThrow(
    "outcome could not be persisted",
  );
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(
    (await relay.getSnapshot(plan.id))?.operations.map(({ state }) => state),
  ).toEqual(["pending", "running", "running"]);
  expect(
    (await relay.resume(plan.id)).operations.map(({ state }) => state),
  ).toEqual(["blocked", "unknown", "unknown"]);
  expect(dispatch).toHaveBeenCalledTimes(2);
});
