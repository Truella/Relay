import { describe, expect, it } from "vitest";
import { validatePlan } from "@relay/core";
import type { AllowedAction, WorkflowPlan } from "@relay/core";
import { memoryAdapter, memoryStorage } from "./support/memory.js";

const providerOrigin = "https://provider.example";
const allowlist: AllowedAction[] = [
  {
    providerOrigin,
    action: "arrive",
    input: {},
    output: { "location.code": "string" },
  },
  {
    providerOrigin,
    action: "ride",
    input: {
      arrival: { type: "string", required: true },
      seats: { type: "integer", required: true },
    },
    output: {},
  },
];
const cost = (amountMinor: number) => ({ currency: "NGN", amountMinor });
const fixture = (): WorkflowPlan => ({
  id: "trip",
  revision: 0,
  constraints: { currency: "NGN", budgetMinor: 350_000, maxConcurrency: 2 },
  operations: [
    {
      id: "ride",
      providerOrigin,
      action: "ride",
      dependsOn: ["arrive"],
      input: { seats: 1 },
      bindings: {
        arrival: { operationId: "arrive", outputPath: "location.code" },
      },
      cost: cost(25_000),
    },
    {
      id: "arrive",
      providerOrigin,
      action: "arrive",
      dependsOn: [],
      input: {},
      bindings: {},
      cost: cost(180_000),
    },
  ],
});

describe("Phase 1 plan validation (V06)", () => {
  it("accepts a typed, allowlisted DAG regardless of operation order", () => {
    const plan = fixture();
    expect(validatePlan(plan, allowlist)).toEqual({ ok: true, plan });
  });

  it.each([
    [
      "duplicate IDs",
      (plan: WorkflowPlan) => {
        plan.operations[1]!.id = "ride";
      },
      /Duplicate operation/,
    ],
    [
      "dependency cycle",
      (plan: WorkflowPlan) => {
        plan.operations[1]!.dependsOn = ["ride"];
      },
      /cycle/,
    ],
    [
      "unknown dependency",
      (plan: WorkflowPlan) => {
        plan.operations[0]!.dependsOn.push("missing");
      },
      /Unknown dependency/,
    ],
    [
      "duplicate dependency",
      (plan: WorkflowPlan) => {
        plan.operations[0]!.dependsOn.push("arrive");
      },
      /Duplicate dependency/,
    ],
    [
      "undeclared dependency",
      (plan: WorkflowPlan) => {
        plan.operations[0]!.dependsOn = [];
      },
      /declared dependency/,
    ],
    [
      "unknown output",
      (plan: WorkflowPlan) => {
        plan.operations[0]!.bindings.arrival!.outputPath = "location.address";
      },
      /compatible input/,
    ],
    [
      "incompatible binding",
      (plan: WorkflowPlan) => {
        plan.operations[0]!.bindings.seats =
          plan.operations[0]!.bindings.arrival!;
        delete plan.operations[0]!.input.seats;
      },
      /compatible input/,
    ],
    [
      "literal and binding collision",
      (plan: WorkflowPlan) => {
        plan.operations[0]!.input.arrival = "ABV";
      },
      /both a literal and a binding/,
    ],
    [
      "wrong literal type",
      (plan: WorkflowPlan) => {
        plan.operations[0]!.input.seats = 1.2;
      },
      /Unexpected input/,
    ],
    [
      "missing required input",
      (plan: WorkflowPlan) => {
        delete plan.operations[0]!.input.seats;
      },
      /Required input/,
    ],
    [
      "unknown action",
      (plan: WorkflowPlan) => {
        plan.operations[0]!.action = "cancel";
      },
      /not allowlisted/,
    ],
    [
      "unlisted origin",
      (plan: WorkflowPlan) => {
        plan.operations[0]!.providerOrigin = "https://other.example";
      },
      /not allowlisted/,
    ],
    [
      "fractional budget",
      (plan: WorkflowPlan) => {
        plan.constraints.budgetMinor = 0.5;
      },
      /int/,
    ],
    [
      "missing budget currency",
      (plan: WorkflowPlan) => {
        delete plan.constraints.currency;
      },
      /requires a currency/,
    ],
    [
      "unknown cost under budget",
      (plan: WorkflowPlan) => {
        delete plan.operations[0]!.cost;
      },
      /explicit cost/,
    ],
    [
      "mixed currencies",
      (plan: WorkflowPlan) => {
        plan.operations[0]!.cost!.currency = "USD";
      },
      /Currency differs/,
    ],
    [
      "over budget",
      (plan: WorkflowPlan) => {
        plan.constraints.budgetMinor = 200_000;
      },
      /exceed budget/,
    ],
    [
      "zero concurrency",
      (plan: WorkflowPlan) => {
        plan.constraints.maxConcurrency = 0;
      },
      /positive|>=1|>0/,
    ],
  ] as const)("rejects %s", (_name, change, message) => {
    const plan = fixture();
    change(plan);
    const result = validatePlan(plan, allowlist);
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.issues.map((issue) => issue.message).join("\n")).toMatch(
        message,
      );
  });

  it("rejects reserved object paths", () => {
    const plan = fixture();
    plan.operations[0]!.bindings.arrival!.outputPath = "location.constructor";
    expect(validatePlan(plan, allowlist).ok).toBe(false);
  });

  it("rejects an origin containing a path", () => {
    const plan = fixture();
    plan.operations[0]!.providerOrigin += "/other";
    expect(validatePlan(plan, allowlist).ok).toBe(false);
  });
});

it("uses the test-only adapter and atomic storage contract", async () => {
  const plan = fixture();
  const outcome = await memoryAdapter({
    status: "unknown",
    reason: "unverified",
  }).verify({
    workflowId: plan.id,
    revision: plan.revision,
    operationId: "ride",
    providerOrigin,
    action: "status",
    originalRequestId: "request",
    lookupField: "requestId",
  });
  expect(outcome.status).toBe("unknown");
  const storage = memoryStorage();
  const timestamp = "2026-12-18T00:00:00Z";
  const snapshot = {
    schemaVersion: 1,
    plan,
    status: "ready",
    createdAt: timestamp,
    updatedAt: timestamp,
    operations: [],
    attempts: [],
    lastSequence: 0,
  } as const;
  const initial = {
    expectedSequence: null,
    snapshot: { ...snapshot, operations: [], attempts: [] },
    events: [],
  };
  expect(
    await Promise.all([storage.commit(initial), storage.commit(initial)]),
  ).toEqual(["committed", "conflict"]);
  expect(await storage.load(plan.id)).toEqual(initial.snapshot);
});
