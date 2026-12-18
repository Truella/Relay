import { BrowserJournal, createRelay } from "@relay/core";
import type { Operation, Outcome, WorkflowEvent } from "@relay/core";
import { createNsDeployAdapter, NSDEPLOY_REVISION } from "@relay/agentic-web";

const provider = new URLSearchParams(location.search).get("provider")!;
const runtimeUrl = new URL("/runtime/index.js", location.origin).href;
const transportUrl = new URL("/runtime/action-transport.js", location.origin)
  .href;
const { boot } = await import(/* @vite-ignore */ runtimeUrl);
const { reviewActions } = await import(/* @vite-ignore */ transportUrl);
const { engine } = await boot("#app");
engine.onConsent = async (info: { peerOrigin: string }) =>
  (await reviewActions(
    [
      {
        action: "discover provider actions",
        origin: info.peerOrigin,
        effect: "read",
        arguments: {},
      },
    ],
    "Review cross-origin contact",
  ))
    ? "allow"
    : "decline";

type Business = Extract<
  Outcome,
  { status: "succeeded" | "failed" | "unknown" }
>;
function decode(
  value: unknown,
  correlation: {
    requestId: string;
    providerRequestId: string;
    purpose: "dispatch" | "compensation";
  },
): Business {
  if (
    !value ||
    typeof value !== "object" ||
    !("requestId" in value) ||
    value.requestId !== correlation.providerRequestId
  ) {
    return { status: "unknown", reason: "No correlated provider record" };
  }
  if ("status" in value && value.status === "rejected") {
    return {
      status: "failed",
      reason: "Unavailable",
      nonExecutionEvidence: { rejectedBeforeWrite: true },
    };
  }
  const expectedState =
    correlation.purpose === "compensation" ? "cancelled" : "reserved";
  if (
    !("receiptId" in value) ||
    typeof value.receiptId !== "string" ||
    !("status" in value) ||
    value.status !== expectedState
  ) {
    return { status: "unknown", reason: "Unverified provider record" };
  }
  return {
    status: "succeeded",
    receipt: {
      requestId: correlation.requestId,
      receiptId: value.receiptId,
      evidence: { state: expectedState },
    },
    output: { state: expectedState },
  };
}

const adapter = await createNsDeployAdapter({
  runtimeRevision: NSDEPLOY_REVISION,
  providers: [
    {
      origin: provider,
      network: "fixture",
      capabilities: [
        { action: "reserve", effect: "write", decode },
        { action: "cancel", effect: "write", decode },
        { action: "lookup", effect: "read", decode },
      ],
    },
  ],
  authorizeOrigin: async (peerOrigin) =>
    (await engine.requestConsent({
      kind: "network",
      peerOrigin,
      peerLabel: "Phase 3 fixture",
      requestText: "Discover provider operations",
      est: { totalTokens: 0, costText: "$0.00 (mock)" },
    })) !== "decline",
});
const journal = new BrowserJournal("relay-nsdeploy-integration");
const relay = createRelay({
  adapter,
  storage: journal,
  executor: journal.executor,
  allowlist: [
    {
      providerOrigin: provider,
      action: "reserve",
      input: { variant: { type: "string", required: true } },
      output: { state: "string" },
    },
    {
      providerOrigin: provider,
      action: "cancel",
      input: { receiptId: { type: "string", required: true } },
      output: { state: "string" },
    },
    {
      providerOrigin: provider,
      action: "lookup",
      input: { requestId: { type: "string", required: true } },
      output: {},
    },
  ],
  recoveryContracts: {
    [provider]: {
      version: "0.1",
      operations: {
        reserve: {
          effect: "write",
          verification: { operation: "lookup", lookupField: "requestId" },
          compensation: {
            operation: "cancel",
            receiptField: "receiptId",
            requiresApproval: true,
            verification: { operation: "lookup", lookupField: "requestId" },
          },
        },
      },
    },
  },
  async approve(scope) {
    if (
      !(await reviewActions(
        [
          {
            action: scope.action,
            origin: scope.providerOrigin,
            effect: "write",
            arguments: {
              input: scope.input,
              revision: scope.revision,
              cost: scope.cost ?? null,
            },
            description: "Approve this Relay revision",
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
const events: WorkflowEvent[] = [];
relay.subscribe((event) => events.push(event));
const operation: Operation = {
  id: "B",
  providerOrigin: provider,
  action: "reserve",
  dependsOn: [],
  bindings: {},
  input: { variant: "unavailable" },
  cost: { currency: "NGN", amountMinor: 40 },
};
Object.assign(window, {
  integration: {
    register: (id: string, variant: string) =>
      relay.register({
        id,
        revision: 0,
        operations: [{ ...operation, input: { variant } }],
        constraints: { currency: "NGN", budgetMinor: 100, maxConcurrency: 1 },
      }),
    start: (id: string) => relay.start(id),
    reverse: (id: string) => relay.requestCompensation(id),
    verify: (id: string) => relay.reconcile(id, "B"),
    async replace() {
      const recovery = events.find(({ type }) => type === "recovery_required")!;
      const chat = engine.top.llm.chat;
      try {
        engine.top.llm.chat = async ({
          messages,
        }: {
          messages: { role: string; content: string }[];
        }) => {
          const payload = JSON.parse(
            messages.filter(({ role }) => role === "user").at(-1)!.content,
          );
          if (payload.failedOperationId !== "B")
            throw new Error("Coordinator received no recovery context");
          return { content: '{"variant":"alternate"}', toolCalls: [] };
        };
        const turn = await engine.runTurn(JSON.stringify(recovery.payload));
        return await relay.proposeReplacement(
          recovery.workflowId,
          Number(recovery.payload.revision),
          "B",
          {
            ...operation,
            input: JSON.parse(turn.text),
            cost: { currency: "NGN", amountMinor: 45 },
          },
        );
      } finally {
        engine.top.llm.chat = chat;
      }
    },
  },
});
