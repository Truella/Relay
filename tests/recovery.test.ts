import { expect, it, vi } from "vitest";
import { createRelay, parseRecoveryContract } from "@relay/core";
import type {
  ApprovalScope,
  DispatchRequest,
  Outcome,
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
} from "./support/scheduling.js";

const origin = plan.operations[0]!.providerOrigin;
const actions = [
  ...allowlist.map((action) =>
    action.action === "reserve"
      ? { ...action, input: { option: { type: "string" as const } } }
      : action,
  ),
  {
    providerOrigin: origin,
    action: "cancel",
    input: { receiptId: { type: "string" as const, required: true } },
    output: {},
  },
  {
    providerOrigin: origin,
    action: "cancelStatus",
    input: { requestId: { type: "string" as const } },
    output: {},
  },
];
const compensation = {
  operation: "cancel",
  receiptField: "receiptId",
  requiresApproval: true,
  verification: { operation: "cancelStatus", lookupField: "requestId" },
} as const;
const contract = {
  version: "0.1",
  operations: {
    reserve: {
      effect: "write",
      verification: { operation: "lookup", lookupField: "requestId" },
      compensation,
    },
    combine: { effect: "write", compensation },
  },
};
const approval = async (scope: ApprovalScope) => ({
  ...scope,
  runtimeReference: crypto.randomUUID(),
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
});
const rejected: Outcome = {
  status: "failed",
  reason: "Unavailable",
  nonExecutionEvidence: { rejectedBeforeWrite: true },
};

it("parses the supported recovery contract and rejects unsupported policy", () => {
  expect(parseRecoveryContract(contract)).toEqual(contract);
  expect(() =>
    parseRecoveryContract({ ...contract, version: "0.2" }),
  ).toThrow();
  expect(() =>
    parseRecoveryContract({
      version: "0.1",
      operations: {
        reserve: {
          effect: "write",
          compensation: {
            ...compensation,
            requiresApproval: false,
          },
        },
      },
    }),
  ).toThrow();
});

it("V10/V11/V13: preserves A, blocks C, validates replacement and accepts only fresh scoped approval", async () => {
  let stale = false;
  let decline = false;
  const approve = vi.fn(async (scope: ApprovalScope) => {
    if (decline) return undefined;
    const fresh = await approval(scope);
    return stale ? { ...fresh, revision: scope.revision - 1 } : fresh;
  });
  const dispatch = vi.fn(async (request: DispatchRequest) => {
    if (request.operationId !== "B") return successFor(request);
    return request.input.option === "alternative"
      ? success(request.requestId, "new-address")
      : rejected;
  });
  const relay = createRelay({
    adapter: fakeAdapter(dispatch),
    storage: memoryStorage(),
    executor: memoryLock(),
    allowlist: actions,
    recoveryContracts: { [origin]: contract },
    approve,
  });
  const events: WorkflowEvent[] = [];
  relay.subscribe((event) => events.push(event));
  await relay.register(plan);
  const failed = await relay.start(plan.id);
  expect(failed.operations.map(({ state }) => state)).toEqual([
    "blocked",
    "succeeded",
    "failed",
  ]);
  const retained = failed.operations[1]!.receipt;
  const event = events.find(({ type }) => type === "recovery_required")!;
  expect(event.payload).toMatchObject({
    failedOperationId: "B",
    preservedIds: ["A"],
    blockedIds: ["C"],
    remainingBudgetMinor: 60,
    revision: 1,
    allowedActions: ["replace"],
  });
  const replace = { ...plan.operations[2]!, input: { option: "alternative" } };
  await expect(
    relay.proposeReplacement(plan.id, 0, "B", replace),
  ).rejects.toThrow("Stale");
  await expect(
    relay.proposeReplacement(plan.id, 1, "B", {
      ...replace,
      cost: { currency: "NGN", amountMinor: 41 },
    }),
  ).rejects.toThrow("Invalid workflow plan");
  await expect(
    relay.proposeReplacement(plan.id, 1, "B", {
      ...replace,
      providerOrigin: "https://other.example",
    }),
  ).rejects.toThrow("Invalid workflow plan");
  await relay.proposeReplacement(plan.id, 1, "B", replace);
  stale = true;
  await relay.resume(plan.id);
  decline = true;
  stale = false;
  await relay.resume(plan.id);
  expect(dispatch).toHaveBeenCalledTimes(2);
  decline = false;
  const complete = await relay.resume(plan.id);
  expect(complete.status).toBe("completed");
  expect(complete.operations[1]!.receipt).toEqual(retained);
  expect(
    approve.mock.calls.some(
      ([scope]) =>
        scope.operationId === "B" &&
        scope.revision === 2 &&
        scope.input.option === "alternative" &&
        scope.cost?.amountMinor === 40,
    ),
  ).toBe(true);
  expect(dispatch.mock.calls.at(-1)?.[0].input).toEqual({
    a: "A",
    b: "new-address",
  });
  const attempts = complete.attempts.filter(
    ({ operationId }) => operationId === "B",
  );
  expect(attempts).toHaveLength(2);
  expect(attempts[0]!.id).not.toBe(attempts[1]!.id);
  expect(attempts[0]!.inputHash).not.toBe(attempts[1]!.inputHash);
});

it("V12: an inconclusive lookup leaves the same write unknown and the dependent blocked", async () => {
  const dispatch = vi.fn(
    async (request: DispatchRequest): Promise<Outcome> =>
      request.operationId === "B"
        ? { status: "unknown", reason: "Disconnected" }
        : successFor(request),
  );
  const lookup = vi.fn(
    async () =>
      ({
        status: "unknown",
        reason: "Missing record alone is inconclusive",
      }) as const,
  );
  const relay = createRelay({
    adapter: fakeAdapter(dispatch, lookup),
    storage: memoryStorage(),
    executor: memoryLock(),
    allowlist: actions,
    recoveryContracts: { [origin]: contract },
  });
  await relay.register(plan);
  const initial = await relay.start(plan.id);
  await expect(
    relay.proposeReplacement(plan.id, 1, "B", plan.operations[2]),
  ).rejects.toThrow("authoritatively failed");
  await relay.reconcile(plan.id, "B");
  const state = await relay.resume(plan.id);
  expect(state.operations.map(({ state }) => state)).toEqual([
    "blocked",
    "succeeded",
    "unknown",
  ]);
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(lookup).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "lookup",
      originalRequestId: initial.attempts.find(
        ({ operationId }) => operationId === "B",
      )?.requestId,
    }),
  );
});

it("V14: confirms each reversal by status before reversing its predecessors", async () => {
  const calls: string[] = [];
  const adapter = fakeAdapter(
    async (request) => successFor(request),
    async (request) => {
      calls.push("verify " + request.operationId);
      return success(request.originalRequestId, request.operationId);
    },
  );
  adapter.compensate = async (request) => {
    calls.push("cancel " + request.operationId);
    expect(request.input).toEqual({
      receiptId: "receipt-" + request.operationId,
    });
    expect(request.approval.action).toBe("cancel");
    return successFor(request);
  };
  const relay = createRelay({
    adapter,
    storage: memoryStorage(),
    executor: memoryLock(),
    allowlist: actions,
    recoveryContracts: { [origin]: contract },
    approve: approval,
  });
  await relay.register(plan);
  await relay.start(plan.id);
  const reversed = await relay.requestCompensation(plan.id);
  expect(reversed.status).toBe("cancelled");
  expect(calls).toEqual([
    "cancel C",
    "verify C",
    "cancel A",
    "verify A",
    "cancel B",
    "verify B",
  ]);
  expect(
    reversed.operations.map(({ state, receipt }) => [
      state,
      receipt?.receiptId,
    ]),
  ).toEqual([
    ["compensated", "receipt-C"],
    ["compensated", "receipt-A"],
    ["compensated", "receipt-B"],
  ]);
  expect(
    reversed.attempts
      .filter(({ kind }) => kind === "compensation")
      .every(
        ({ verificationOutcome }) =>
          verificationOutcome?.status === "succeeded",
      ),
  ).toBe(true);
});

it.each(["unsupported", "failed", "unknown"] as const)(
  "V15: reports %s compensation and preserves its predecessors",
  async (reason) => {
    const adapter = fakeAdapter(async (request) => successFor(request));
    const cancel = vi.fn(
      async (): Promise<Outcome> =>
        reason === "failed"
          ? rejected
          : { status: "unknown", reason: "response lost" },
    );
    adapter.compensate = cancel;
    const selected =
      reason === "unsupported"
        ? { ...contract, operations: { reserve: contract.operations.reserve } }
        : contract;
    const relay = createRelay({
      adapter,
      storage: memoryStorage(),
      executor: memoryLock(),
      allowlist: actions,
      recoveryContracts: { [origin]: selected },
      approve: approval,
    });
    await relay.register(plan);
    await relay.start(plan.id);
    const partial = await relay.requestCompensation(plan.id);
    expect(partial.status).toBe("partially_compensated");
    expect(
      partial.operations.map(({ state, blockedReason }) => [
        state,
        blockedReason,
      ]),
    ).toEqual([
      ["compensation_failed", reason],
      ["succeeded", "dependent_compensation"],
      ["succeeded", "dependent_compensation"],
    ]);
    await relay.requestCompensation(plan.id);
    expect(cancel).toHaveBeenCalledTimes(reason === "unsupported" ? 0 : 1);
  },
);

it("reconciles an uncertain reversal by its original ID without reissuing it", async () => {
  let recordsAvailable = false;
  const lookup = vi.fn(async (request) =>
    recordsAvailable
      ? success(request.originalRequestId, request.operationId)
      : ({ status: "unknown", reason: "Unavailable" } as const),
  );
  const adapter = fakeAdapter(async (request) => successFor(request), lookup);
  const cancel = vi.fn(
    async () => ({ status: "unknown", reason: "Lost response" }) as const,
  );
  adapter.compensate = cancel;
  const relay = createRelay({
    adapter,
    storage: memoryStorage(),
    executor: memoryLock(),
    allowlist: actions,
    recoveryContracts: { [origin]: contract },
    approve: approval,
  });
  await relay.register(plan);
  await relay.start(plan.id);
  const partial = await relay.requestCompensation(plan.id);
  const cancellation = partial.attempts.find(
    ({ kind }) => kind === "compensation",
  )!;
  expect(partial.operations[0]?.state).toBe("compensation_failed");
  recordsAvailable = true;
  const reconciled = await relay.reconcileCompensation(plan.id, "C");
  expect(reconciled.operations[0]?.state).toBe("compensated");
  expect(reconciled.operations[0]?.receipt?.receiptId).toBe("receipt-C");
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(lookup).toHaveBeenLastCalledWith(
    expect.objectContaining({
      originalRequestId: cancellation.requestId,
      purpose: "compensation",
    }),
  );
});
