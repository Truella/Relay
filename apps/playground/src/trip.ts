import type {
  AllowedAction,
  JsonObject,
  Operation,
  Outcome,
  ValueType,
  WorkflowPlan,
} from "@relay/core";
import { createNsDeployAdapter, NSDEPLOY_REVISION } from "@relay/agentic-web";
import type { RuntimeCapability } from "@relay/agentic-web";

export type Scenario = "normal" | "hotel-failure" | "lost-flight";
export type Origins = Record<"airline" | "hotel" | "transport", string>;
export interface Session {
  id: string;
  scenario: Scenario;
  goal: string;
}
export const scenarios: Record<Scenario, string> = {
  normal: "Normal trip",
  "hotel-failure": "Hotel unavailable",
  "lost-flight": "Flight response lost",
};
export const preset =
  "Plan a Lagos to Abuja trip with a flight, a hotel and an airport ride.";
export const names: Record<string, string> = {
  flight: "Flight",
  hotel: "Hotel",
  ride: "Airport ride",
};
export const items: Record<string, string> = {
  AB100: "Relay Air · AB100",
  garden: "Garden House",
  terrace: "Terrace House",
  "airport-ride": "Abuja airport transfer",
};
const cost = (amountMinor: number) => ({ currency: "NGN", amountMinor });

export function tripPlan(session: Session, origins: Origins): WorkflowPlan {
  return {
    id: session.id,
    revision: 0,
    constraints: { maxConcurrency: 2, currency: "NGN", budgetMinor: 35000000 },
    operations: [
      {
        id: "flight",
        providerOrigin: origins.airline,
        action: "reserve",
        input: { itemId: "AB100" },
        dependsOn: [],
        bindings: {},
        cost: cost(18000000),
      },
      {
        id: "hotel",
        providerOrigin: origins.hotel,
        action: "reserve",
        input: { itemId: "garden" },
        dependsOn: [],
        bindings: {},
        cost: cost(12000000),
      },
      {
        id: "ride",
        providerOrigin: origins.transport,
        action: "reserve",
        input: { itemId: "airport-ride" },
        dependsOn: ["flight", "hotel"],
        cost: cost(2500000),
        bindings: {
          arrivalAirport: {
            operationId: "flight",
            outputPath: "arrivalAirport",
          },
          arrivalTime: { operationId: "flight", outputPath: "arrivalTime" },
          flightProof: { operationId: "flight", outputPath: "flightProof" },
          hotelAddress: { operationId: "hotel", outputPath: "hotelAddress" },
          hotelProof: { operationId: "hotel", outputPath: "hotelProof" },
        },
      },
    ],
  };
}

export async function proposeAlternate(
  original: Operation,
  context: JsonObject,
): Promise<Operation> {
  const moduleUrl = new URL("/runtime/engine.js", location.origin).href;
  const { Engine } = await import(/* @vite-ignore */ moduleUrl);
  const engine = new Engine({ originUrl: location.origin });
  await engine.loadTop();
  engine.top.llm.chat = async ({
    messages,
  }: {
    messages: { role: string; content: string }[];
  }) => {
    const payload = JSON.parse(
      messages.filter(({ role }) => role === "user").at(-1)!.content,
    );
    if (
      payload.failedOperationId !== "hotel" ||
      !payload.allowedActions.includes("replace")
    ) {
      throw new Error(
        "The deterministic coordinator has no supported alternative for this operation.",
      );
    }
    return { content: '{"itemId":"terrace"}', toolCalls: [] };
  };
  const reply = await engine.runTurn(JSON.stringify(context));
  const result = JSON.parse(reply.text);
  if (result.itemId !== "terrace")
    throw new Error("Coordinator returned an unsupported hotel.");
  return { ...original, input: { itemId: "terrace" }, cost: cost(13500000) };
}

type Business = Extract<
  Outcome,
  { status: "succeeded" | "failed" | "unknown" }
>;
const stringInput = (fields: string[]) =>
  Object.fromEntries(
    fields.map((field) => [field, { type: "string" as const, required: true }]),
  );
const declared = {
  airline: ["arrivalAirport", "arrivalTime", "flightProof"],
  hotel: ["hotelAddress", "hotelProof"],
  transport: ["arrivalAirport", "arrivalTime", "hotelAddress"],
};

function decoder(
  fields: string[],
  session: Session,
): RuntimeCapability["decode"] {
  return (value, correlation): Business => {
    if (
      !value ||
      typeof value !== "object" ||
      !("requestId" in value) ||
      value.requestId !== correlation.providerRequestId ||
      !("status" in value)
    ) {
      return { status: "unknown", reason: "Uncorrelated provider response" };
    }
    if (value.status === "rejected") {
      const reason =
        "reason" in value && typeof value.reason === "string"
          ? value.reason
          : "rejected";
      return { status: "failed", reason, nonExecutionEvidence: { reason } };
    }
    const expected =
      correlation.purpose === "compensation" ? "cancelled" : "reserved";
    if (
      value.status !== expected ||
      !("receiptId" in value) ||
      typeof value.receiptId !== "string" ||
      !/^[a-f0-9-]{36}$/.test(value.receiptId) ||
      !("output" in value) ||
      !value.output ||
      typeof value.output !== "object" ||
      !("costMinor" in value) ||
      typeof value.costMinor !== "number" ||
      !Number.isSafeInteger(value.costMinor) ||
      value.costMinor < 0 ||
      !("currency" in value) ||
      value.currency !== "NGN"
    ) {
      return {
        status: "unknown",
        reason: "Provider cannot confirm the requested state",
      };
    }
    const output: JsonObject = {};
    for (const field of fields) {
      const entry = Object.getOwnPropertyDescriptor(value.output, field)?.value;
      if (typeof entry !== "string")
        return { status: "unknown", reason: "Invalid provider output" };
      output[field] = entry;
    }
    return {
      status: "succeeded",
      output,
      receipt: {
        requestId: correlation.requestId,
        receiptId: value.receiptId,
        evidence: {
          recordPath: "/records/" + value.receiptId + "?demo=" + session.id,
          costMinor: value.costMinor,
          state: expected,
        },
      },
    };
  };
}

export async function tripAdapter(
  origins: Origins,
  session: Session,
  authorizeOrigin: (origin: string) => Promise<boolean>,
) {
  const keys = ["airline", "hotel", "transport"] as const;
  const providers = keys.map((network) => {
    const decode = decoder(declared[network], session);
    return {
      origin: origins[network],
      network,
      actionContext: {
        demoSession: session.id,
        demoScenario: session.scenario,
      },
      capabilities: [
        { action: "reserve", effect: "write" as const, decode },
        { action: "get_status", effect: "read" as const, decode },
        {
          action: "cancel",
          effect: "write" as const,
          decode: decoder([], session),
        },
      ],
    };
  });
  const allowlist: AllowedAction[] = providers.flatMap(
    ({ origin, network }) => [
      {
        providerOrigin: origin,
        action: "reserve",
        input: stringInput(
          network === "transport"
            ? ["itemId", ...declared.airline, ...declared.hotel]
            : ["itemId"],
        ),
        output: Object.fromEntries(
          declared[network].map((field) => [field, "string" as ValueType]),
        ),
      },
      {
        providerOrigin: origin,
        action: "get_status",
        input: stringInput(["requestId"]),
        output: {},
      },
      {
        providerOrigin: origin,
        action: "cancel",
        input: stringInput(["receiptId"]),
        output: {},
      },
    ],
  );
  // The contracts describe the fixed provider actions served with this Playground.
  // Actual provider discovery still occurs only after contact consent.
  const contract = {
    version: "0.1",
    operations: {
      reserve: {
        effect: "write",
        verification: { operation: "get_status", lookupField: "requestId" },
        compensation: {
          operation: "cancel",
          receiptField: "receiptId",
          requiresApproval: true,
          verification: { operation: "get_status", lookupField: "requestId" },
        },
      },
    },
  };
  return {
    adapter: await createNsDeployAdapter({
      runtimeRevision: NSDEPLOY_REVISION,
      providers,
      authorizeOrigin,
    }),
    allowlist,
    recoveryContracts: Object.fromEntries(
      providers.map(({ origin }) => [origin, contract]),
    ),
  };
}
