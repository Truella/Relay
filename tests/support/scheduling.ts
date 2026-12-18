import { WorkflowBusyError } from "@relay/core";
import type {
  Adapter,
  AllowedAction,
  DispatchRequest,
  ExecutorLock,
  Outcome,
  VerificationMapping,
  WorkflowPlan,
} from "@relay/core";

const origin = "https://provider.example";
export const allowlist: AllowedAction[] = [
  {
    providerOrigin: origin,
    action: "reserve",
    input: {},
    output: { value: "string" },
  },
  {
    providerOrigin: origin,
    action: "combine",
    input: {
      a: { type: "string", required: true },
      b: { type: "string", required: true },
    },
    output: { value: "string" },
  },
  {
    providerOrigin: origin,
    action: "lookup",
    input: { requestId: { type: "string" } },
    output: {},
  },
];
export const verification: VerificationMapping[] = [
  {
    providerOrigin: origin,
    operationAction: "reserve",
    action: "lookup",
    lookupField: "requestId",
  },
];

export const plan: WorkflowPlan = {
  id: "fixture",
  revision: 1,
  constraints: { maxConcurrency: 2, budgetMinor: 100, currency: "NGN" },
  operations: [
    {
      id: "C",
      providerOrigin: origin,
      action: "combine",
      dependsOn: ["A", "B"],
      bindings: {
        a: { operationId: "A", outputPath: "value" },
        b: { operationId: "B", outputPath: "value" },
      },
      input: {},
      cost: { currency: "NGN", amountMinor: 20 },
    },
    ...["A", "B"].map((id) => ({
      id,
      providerOrigin: origin,
      action: "reserve",
      dependsOn: [],
      bindings: {},
      input: {},
      cost: { currency: "NGN", amountMinor: 40 },
    })),
  ],
};

export function success(requestId: string, value: string): Outcome {
  return {
    status: "succeeded",
    receipt: { requestId, receiptId: "receipt-" + value, evidence: {} },
    output: { value },
  };
}

export function fakeAdapter(
  dispatch: Adapter["dispatch"],
  verify?: Adapter["verify"],
): Adapter {
  return {
    dispatch,
    verify:
      verify ??
      (async () => ({ status: "unknown", reason: "fixture unverifiable" })),
    compensate: async () => {
      throw new Error("Out of scope");
    },
  };
}

export function memoryLock(): ExecutorLock {
  const running = new Set<string>();
  return {
    async run(id, execute) {
      if (running.has(id)) throw new WorkflowBusyError();
      running.add(id);
      try {
        return await execute();
      } finally {
        running.delete(id);
      }
    },
  };
}

export function successFor(request: DispatchRequest): Outcome {
  return success(request.requestId, request.operationId);
}
