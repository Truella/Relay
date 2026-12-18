import { BrowserJournal, createRelay } from "@relay/core";
import type {
  AllowedAction,
  JsonObject,
  Outcome,
  ValueType,
  WorkflowPlan,
} from "@relay/core";
import { createNsDeployAdapter, NSDEPLOY_REVISION } from "@relay/agentic-web";
import type { RuntimeCapability } from "@relay/agentic-web";

const params = new URLSearchParams(location.search);
const airline = params.get("airline")!;
const hotel = params.get("hotel")!;
const transport = params.get("transport")!;
const runtime = new URL("/runtime/action-transport.js", location.origin).href;
const { reviewActions } = await import(/* @vite-ignore */ runtime);
const providers = [
  {
    origin: airline,
    network: "airline",
    fields: ["arrivalAirport", "arrivalTime", "flightProof"],
  },
  { origin: hotel, network: "hotel", fields: ["hotelAddress", "hotelProof"] },
  {
    origin: transport,
    network: "transport",
    fields: ["arrivalAirport", "arrivalTime", "hotelAddress"],
  },
];
type Business = Extract<
  Outcome,
  { status: "succeeded" | "failed" | "unknown" }
>;
const stringFields = (fields: string[]) =>
  Object.fromEntries(
    fields.map((field) => [field, { type: "string" as const, required: true }]),
  );
function decoder(fields: string[]): RuntimeCapability["decode"] {
  return (value, correlation): Business => {
    if (
      !value ||
      typeof value !== "object" ||
      !("requestId" in value) ||
      value.requestId !== correlation.providerRequestId
    ) {
      return { status: "unknown", reason: "Uncorrelated provider response" };
    }
    if ("status" in value && value.status === "rejected") {
      const reason =
        "reason" in value && typeof value.reason === "string"
          ? value.reason
          : "rejected";
      return { status: "failed", reason, nonExecutionEvidence: { reason } };
    }
    const expected =
      correlation.purpose === "compensation" ? "cancelled" : "reserved";
    if (
      !("status" in value) ||
      value.status !== expected ||
      !("receiptId" in value) ||
      typeof value.receiptId !== "string" ||
      !("output" in value) ||
      !value.output ||
      typeof value.output !== "object"
    ) {
      return {
        status: "unknown",
        reason: "Provider cannot confirm the requested state",
      };
    }
    const output: JsonObject = {};
    for (const field of fields) {
      const candidate = Object.getOwnPropertyDescriptor(
        value.output,
        field,
      )?.value;
      if (typeof candidate !== "string")
        return { status: "unknown", reason: "Invalid provider output" };
      output[field] = candidate;
    }
    return {
      status: "succeeded",
      receipt: {
        requestId: correlation.requestId,
        receiptId: value.receiptId,
        evidence: {
          state: expected,
          recordPath: "/records/" + value.receiptId,
        },
      },
      output,
    };
  };
}

const approved = new Set<string>();
async function authorizeOrigin(origin: string) {
  if (approved.has(origin)) return true;
  const allowed: boolean = await reviewActions(
    [{ action: "Discover provider", origin, effect: "read", arguments: {} }],
    "Provider contact",
  );
  if (allowed) approved.add(origin);
  return allowed;
}
const adapter = await createNsDeployAdapter({
  runtimeRevision: NSDEPLOY_REVISION,
  providers: providers.map(({ origin, network, fields }) => ({
    origin,
    network,
    capabilities: [
      { action: "reserve", effect: "write", decode: decoder(fields) },
      { action: "get_status", effect: "read", decode: decoder(fields) },
      { action: "cancel", effect: "write", decode: decoder([]) },
    ],
  })),
  authorizeOrigin,
});
const allowlist: AllowedAction[] = providers.flatMap(
  ({ origin, network, fields }) => [
    {
      providerOrigin: origin,
      action: "reserve",
      input: stringFields(
        network === "transport"
          ? [
              "itemId",
              "arrivalAirport",
              "arrivalTime",
              "hotelAddress",
              "flightProof",
              "hotelProof",
            ]
          : ["itemId"],
      ),
      output: Object.fromEntries(
        fields.map((field) => [field, "string" as ValueType]),
      ),
    },
    {
      providerOrigin: origin,
      action: "get_status",
      input: stringFields(["requestId"]),
      output: {},
    },
    {
      providerOrigin: origin,
      action: "cancel",
      input: stringFields(["receiptId"]),
      output: {},
    },
  ],
);
const recoveryContracts: Record<string, unknown> = {};
for (const { origin } of providers) {
  if (!(await authorizeOrigin(origin)))
    throw new Error("Provider contact declined");
  const response = await fetch(origin + "/recovery-contract.json", {
    redirect: "error",
  });
  if (!response.ok) throw new Error("Missing recovery contract");
  recoveryContracts[origin] = await response.json();
}
const journal = new BrowserJournal("phase-four-provider-test");
const relay = createRelay({
  adapter,
  storage: journal,
  executor: journal.executor,
  allowlist,
  recoveryContracts,
  async approve(scope) {
    if (
      !(await reviewActions(
        [
          {
            action: scope.action,
            origin: scope.providerOrigin,
            effect: "write",
            arguments: { input: scope.input, cost: scope.cost ?? null },
            description: "Workflow approval",
          },
        ],
        "Relay approval",
      ))
    )
      return;
    return {
      ...scope,
      runtimeReference: crypto.randomUUID(),
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
    };
  },
});
const cost = (amountMinor: number) => ({ currency: "NGN", amountMinor });
const plan: WorkflowPlan = {
  id: "trip",
  revision: 0,
  constraints: { maxConcurrency: 1, currency: "NGN", budgetMinor: 35000000 },
  operations: [
    {
      id: "flight",
      providerOrigin: airline,
      action: "reserve",
      input: { itemId: "AB100" },
      dependsOn: [],
      bindings: {},
      cost: cost(18000000),
    },
    {
      id: "hotel",
      providerOrigin: hotel,
      action: "reserve",
      input: { itemId: "garden" },
      dependsOn: [],
      bindings: {},
      cost: cost(12000000),
    },
    {
      id: "ride",
      providerOrigin: transport,
      action: "reserve",
      input: { itemId: "airport-ride" },
      dependsOn: ["flight", "hotel"],
      cost: cost(2500000),
      bindings: Object.fromEntries(
        [
          ["flight", "arrivalAirport"],
          ["flight", "arrivalTime"],
          ["flight", "flightProof"],
          ["hotel", "hotelAddress"],
          ["hotel", "hotelProof"],
        ].map(([operationId, field]) => [
          field!,
          { operationId: operationId!, outputPath: field! },
        ]),
      ),
    },
  ],
};
Object.assign(window, {
  providerTest: {
    async run() {
      await relay.register(plan);
      return relay.start(plan.id);
    },
    reverse: () => relay.requestCompensation(plan.id),
    lookupManualHotel: (providerRequestId: string) =>
      adapter.verify({
        workflowId: plan.id,
        revision: 0,
        operationId: "hotel",
        providerOrigin: hotel,
        action: "get_status",
        lookupField: "requestId",
        originalRequestId: providerRequestId.slice(0, -2),
      }),
  },
});
