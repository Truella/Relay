import { z } from "zod";
import type {
  Adapter,
  ApprovalReference,
  CompensationRequest,
  DispatchRequest,
  OperationSnapshot,
  Outcome,
  WorkflowEvent,
  WorkflowSnapshot,
  WorkflowStorage,
} from "./contracts.js";
import { parseRecoveryContract } from "./recovery.js";
import type { ExecutorLock } from "./executor.js";
import type { JsonObject, JsonValue, Operation, WorkflowPlan } from "./plan.js";
import { compatible, own, typeOf, validatePlan } from "./validate.js";
import type { AllowedAction, ValidationIssue } from "./validate.js";

export interface VerificationMapping {
  providerOrigin: string;
  operationAction: string;
  action: string;
  lookupField: string;
}

export type ApprovalScope = Pick<
  ApprovalReference,
  "providerOrigin" | "action" | "inputHash" | "revision"
> & {
  workflowId: string;
  operationId: string;
  input: JsonObject;
  cost?: Operation["cost"];
};

interface Options {
  adapter: Adapter;
  storage: WorkflowStorage;
  executor: ExecutorLock;
  allowlist: readonly AllowedAction[];
  verification?: readonly VerificationMapping[];
  recoveryContracts?: Readonly<Record<string, unknown>>;
  approve?: (scope: ApprovalScope) => Promise<ApprovalReference | undefined>;
}

type Completion = { item: OperationSnapshot; outcome: Outcome };
type Listener = (event: WorkflowEvent) => void;
type EventData = Pick<WorkflowEvent, "type" | "payload">;
const jsonObject = z.record(z.string(), z.json());
const reason = z.string().min(1);
const outcomeSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("succeeded"),
    receipt: z.object({
      requestId: reason,
      receiptId: reason,
      evidence: jsonObject,
    }),
    output: jsonObject,
  }),
  z.object({
    status: z.literal("failed"),
    reason,
    nonExecutionEvidence: jsonObject.refine(
      (evidence) => Object.keys(evidence).length > 0,
    ),
  }),
  z.object({ status: z.literal("unknown"), reason }),
  z.object({ status: z.literal("pending_approval"), reason }),
  z.object({ status: z.literal("denied"), reason }),
]);

export class InvalidPlanError extends Error {
  constructor(readonly issues: readonly ValidationIssue[]) {
    super("Invalid workflow plan");
    this.name = "InvalidPlanError";
  }
}

function pathValue(value: JsonObject, path: string): JsonValue | undefined {
  let current: JsonValue | undefined = value;
  for (const field of path.split(".")) {
    if (!current || typeof current !== "object" || Array.isArray(current))
      return undefined;
    current = own(current, field);
  }
  return current;
}

function canonicalJson(value: JsonValue): string {
  if (Array.isArray(value))
    return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    return (
      "{" +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ":" + canonicalJson(value[key]!))
        .join(",") +
      "}"
    );
  }
  return JSON.stringify(value);
}

async function hashInput(input: JsonObject): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(input));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function waitForCompletion(
  active: Iterable<Promise<Completion>>,
  signal?: AbortSignal,
): Promise<Completion | undefined> {
  if (!signal || signal.aborted) return Promise.race(active);
  let stop!: () => void;
  const promise = new Promise<undefined>((resolve) => {
    stop = () => resolve(undefined);
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([...active, promise]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

function summary(snapshot: WorkflowSnapshot): WorkflowSnapshot["status"] {
  const operations = snapshot.operations;
  if (
    operations.some(
      ({ state }) => state === "running" || state === "compensating",
    )
  )
    return "executing";
  if (snapshot.compensationRequested) {
    return operations.some(
      ({ state }) =>
        state === "succeeded" ||
        state === "unknown" ||
        state === "compensation_failed",
    )
      ? "partially_compensated"
      : "cancelled";
  }
  if (operations.every(({ state }) => state === "succeeded"))
    return "completed";
  if (operations.some(({ state }) => state === "unknown")) return "interrupted";
  if (operations.some(({ state }) => state === "cancelled")) return "cancelled";
  if (operations.some(({ state }) => state === "pending" || state === "ready"))
    return "ready";
  if (
    operations.some(
      ({ blockedReason }) =>
        blockedReason === "approval" || blockedReason === "pending_approval",
    )
  ) {
    return "awaiting_approval";
  }
  return "recovery_required";
}

export function createRelay({
  adapter,
  storage,
  executor,
  allowlist,
  verification = [],
  recoveryContracts = {},
  approve,
}: Options) {
  const policies = structuredClone(allowlist);
  const lookups = structuredClone(verification);
  const contracts = new Map(
    Object.entries(recoveryContracts).map(([origin, value]) => [
      origin,
      parseRecoveryContract(value),
    ]),
  );
  const operationContract = (operation: Operation) => {
    const contract = contracts.get(operation.providerOrigin);
    if (
      !contract ||
      (operation.recoveryContractVersion &&
        operation.recoveryContractVersion !== contract.version)
    )
      return undefined;
    return own(contract.operations, operation.action);
  };
  const listeners = new Set<Listener>();
  const findAction = (operation: Operation) =>
    policies.find(
      ({ providerOrigin, action }) =>
        providerOrigin === operation.providerOrigin &&
        action === operation.action,
    );

  function approvalMatches(
    scope: Pick<
      ApprovalScope,
      "providerOrigin" | "action" | "inputHash" | "revision"
    >,
    approval: ApprovalReference | undefined,
  ): approval is ApprovalReference {
    return Boolean(
      approval?.runtimeReference &&
      Date.parse(approval.expiresAt) > Date.now() &&
      approval.providerOrigin === scope.providerOrigin &&
      approval.action === scope.action &&
      approval.inputHash === scope.inputHash &&
      approval.revision === scope.revision,
    );
  }

  async function obtainApproval(
    snapshot: WorkflowSnapshot,
    operation: Operation,
    input: JsonObject,
    inputHash: string,
  ) {
    const scope: ApprovalScope = {
      workflowId: snapshot.plan.id,
      operationId: operation.id,
      revision: snapshot.plan.revision,
      providerOrigin: operation.providerOrigin,
      action: operation.action,
      inputHash,
      input,
      ...(operation.cost ? { cost: operation.cost } : {}),
    };
    const reference = await approve?.(structuredClone(scope));
    return approvalMatches(scope, reference) &&
      !snapshot.attempts.some(
        ({ approval }) =>
          approval?.runtimeReference === reference.runtimeReference,
      )
      ? {
          runtimeReference: reference.runtimeReference,
          providerOrigin: reference.providerOrigin,
          action: reference.action,
          inputHash: reference.inputHash,
          revision: reference.revision,
          expiresAt: reference.expiresAt,
        }
      : undefined;
  }

  async function persist(
    snapshot: WorkflowSnapshot,
    events: EventData[],
    initial = false,
  ) {
    const previous = snapshot.lastSequence;
    const timestamp = new Date().toISOString();
    const journalEvents: WorkflowEvent[] = events.map(
      ({ type, payload }, offset) => ({
        id: crypto.randomUUID(),
        workflowId: snapshot.plan.id,
        sequence: previous + offset + 1,
        timestamp,
        actor: "relay",
        type,
        payload,
      }),
    );
    snapshot.lastSequence += events.length;
    snapshot.updatedAt = timestamp;
    snapshot.status = summary(snapshot);
    const result = await storage.commit({
      expectedSequence: initial ? null : previous,
      snapshot,
      events: journalEvents,
    });
    if (result !== "committed") throw new Error("Workflow journal conflict");
    for (const event of journalEvents) {
      for (const listener of listeners) {
        try {
          listener(structuredClone(event));
        } catch {
          /* Observers cannot invalidate a commit. */
        }
      }
    }
  }

  function validate(plan: unknown): WorkflowPlan {
    const result = validatePlan(plan, policies);
    if (!result.ok) throw new InvalidPlanError(result.issues);
    return result.plan;
  }

  async function register(value: unknown): Promise<WorkflowSnapshot> {
    const plan = validate(value);
    const timestamp = new Date().toISOString();
    const snapshot: WorkflowSnapshot = {
      schemaVersion: 1,
      plan,
      status: "ready",
      createdAt: timestamp,
      updatedAt: timestamp,
      operations: plan.operations.map((operation) => ({
        operation,
        state: "pending",
      })),
      attempts: [],
      lastSequence: 0,
    };
    await persist(
      snapshot,
      [{ type: "workflow_registered", payload: { revision: plan.revision } }],
      true,
    );
    return snapshot;
  }

  async function load(workflowId: string) {
    const snapshot = await storage.load(workflowId);
    if (!snapshot) throw new Error("Workflow not found");
    validate(snapshot.plan);
    return snapshot;
  }

  function recordOutcome(
    snapshot: WorkflowSnapshot,
    item: OperationSnapshot,
    outcome: Outcome,
  ): EventData {
    const attempt = snapshot.attempts.find(
      ({ id }) => id === item.currentAttemptId,
    );
    if (!attempt) throw new Error("Operation has no journaled attempt");
    attempt.outcome = outcome;
    switch (outcome.status) {
      case "succeeded":
        item.state = "succeeded";
        item.receipt = outcome.receipt;
        item.output = outcome.output;
        delete item.blockedReason;
        break;
      case "denied":
      case "pending_approval":
        item.state = "blocked";
        item.blockedReason = outcome.status;
        break;
      default:
        item.state = outcome.status;
    }
    return {
      type: "outcome_recorded",
      payload: {
        operationId: item.operation.id,
        attemptId: attempt.id,
        status: outcome.status,
      },
    };
  }

  function checkOutcome(
    operation: Operation,
    requestId: string,
    result: unknown,
  ): Outcome {
    const parsed = outcomeSchema.safeParse(result);
    if (!parsed.success)
      return { status: "unknown", reason: "Malformed adapter outcome" };
    const outcome = parsed.data;
    if (outcome.status !== "succeeded") return outcome;
    const action = findAction(operation);
    if (outcome.receipt.requestId !== requestId || !action) {
      return { status: "unknown", reason: "Unverified receipt" };
    }
    for (const [path, expected] of Object.entries(action.output)) {
      const value = pathValue(outcome.output, path);
      if (value === undefined || !compatible(typeOf(value), expected)) {
        return {
          status: "unknown",
          reason: "Provider output does not match the action declaration",
        };
      }
    }
    return outcome;
  }

  async function restore(snapshot: WorkflowSnapshot) {
    const events = snapshot.operations
      .filter(({ state }) => state === "running")
      .map((item) =>
        recordOutcome(snapshot, item, {
          status: "unknown",
          reason: "Interrupted after dispatch intent",
        }),
      );
    for (const item of snapshot.operations.filter(
      ({ state }) => state === "compensating",
    )) {
      const attempt = snapshot.attempts.find(
        ({ id }) => id === item.compensationAttemptId,
      );
      if (!attempt) throw new Error("Compensation has no journaled intent");
      attempt.outcome = {
        status: "unknown",
        reason: "Interrupted after compensation intent",
      };
      item.state = "compensation_failed";
      item.blockedReason = "unknown";
      events.push({
        type: "compensation_outcome",
        payload: { operationId: item.operation.id, status: "unknown" },
      });
    }
    if (events.length) await persist(snapshot, events);
  }

  function resolveInput(
    item: OperationSnapshot,
    operations: Map<string, OperationSnapshot>,
  ) {
    const action = findAction(item.operation);
    if (!action) throw new Error("Action is no longer allowed");
    const input = { ...item.operation.input };
    for (const [field, binding] of Object.entries(item.operation.bindings)) {
      const previous = operations.get(binding.operationId)?.output;
      const value = previous && pathValue(previous, binding.outputPath);
      const expected = own(action.input, field);
      if (
        value === undefined ||
        !expected ||
        !compatible(typeOf(value), expected.type)
      )
        return undefined;
      input[field] = value;
    }
    return input;
  }

  async function dispatch(
    request: DispatchRequest,
    operation: Operation,
  ): Promise<Outcome> {
    try {
      return checkOutcome(
        operation,
        request.requestId,
        await adapter.dispatch(structuredClone(request)),
      );
    } catch {
      return {
        status: "unknown",
        reason: "Dispatch ended without a verified outcome",
      };
    }
  }

  async function run(
    workflowId: string,
    signal?: AbortSignal,
  ): Promise<WorkflowSnapshot> {
    return executor.run(workflowId, async () => {
      const snapshot = await load(workflowId);
      await restore(snapshot);
      if (snapshot.compensationRequested) return snapshot;
      const operations = new Map(
        snapshot.operations.map((item) => [item.operation.id, item]),
      );
      if (approve) {
        const retryable = snapshot.operations.filter(
          ({ state, blockedReason }) =>
            state === "blocked" && blockedReason === "approval",
        );
        for (const item of retryable) {
          item.state = "pending";
          delete item.blockedReason;
        }
        if (retryable.length)
          await persist(
            snapshot,
            retryable.map(({ operation }) => ({
              type: "approval_review_requested",
              payload: { operationId: operation.id },
            })),
          );
      }
      const active = new Map<string, Promise<Completion>>();
      try {
        for (;;) {
          const events: EventData[] = [];
          const claims: {
            item: OperationSnapshot;
            request: DispatchRequest;
          }[] = [];
          for (const item of operations.values()) {
            const { id, providerOrigin, action, dependsOn } = item.operation;
            const dependencyBlocked =
              item.state === "blocked" && item.blockedReason === "dependency";
            if (
              item.state !== "pending" &&
              item.state !== "ready" &&
              !dependencyBlocked
            )
              continue;
            if (signal?.aborted) {
              item.state = "cancelled";
              delete item.blockedReason;
              events.push({
                type: "pending_cancelled",
                payload: { operationId: id },
              });
              continue;
            }
            const dependencies = dependsOn.map(
              (dependency) => operations.get(dependency)?.state,
            );
            if (dependencies.some((state) => state !== "succeeded")) {
              if (
                !dependencyBlocked &&
                dependencies.some(
                  (state) =>
                    state === "failed" ||
                    state === "unknown" ||
                    state === "cancelled" ||
                    state === "blocked",
                )
              ) {
                item.state = "blocked";
                item.blockedReason = "dependency";
                events.push({
                  type: "operation_blocked",
                  payload: { operationId: id },
                });
              }
              continue;
            }
            if (
              active.size + claims.length >=
              snapshot.plan.constraints.maxConcurrency
            )
              continue;
            const input = resolveInput(item, operations);
            if (!input) {
              item.state = "blocked";
              item.blockedReason = "invalid_binding";
              events.push({
                type: "operation_blocked",
                payload: { operationId: id },
              });
              continue;
            }
            const attemptId = crypto.randomUUID();
            const requestId = crypto.randomUUID();
            const inputHash = await hashInput(input);
            const needsApproval =
              Boolean(approve) || item.requiresApproval === true;
            const approval = needsApproval
              ? await obtainApproval(snapshot, item.operation, input, inputHash)
              : undefined;
            if (needsApproval && !approval) {
              item.state = "blocked";
              item.blockedReason = "approval";
              events.push({
                type: "approval_required",
                payload: { operationId: id, revision: snapshot.plan.revision },
              });
              continue;
            }
            item.currentAttemptId = attemptId;
            item.state = "running";
            delete item.blockedReason;
            snapshot.attempts.push({
              id: attemptId,
              operationId: id,
              requestId,
              inputHash,
              intendedAt: new Date().toISOString(),
              ...(approval ? { approval } : {}),
            });
            claims.push({
              item,
              request: {
                workflowId,
                revision: snapshot.plan.revision,
                operationId: id,
                providerOrigin,
                action,
                attemptId,
                requestId,
                input,
                ...(approval ? { approval } : {}),
              },
            });
            events.push({
              type: "dispatch_intended",
              payload: { operationId: id, attemptId },
            });
          }
          if (events.length) await persist(snapshot, events);
          for (const { item, request } of claims) {
            const attempt = snapshot.attempts.find(
              ({ id }) => id === request.attemptId,
            )!;
            const expired =
              request.approval &&
              !approvalMatches(
                { ...request, inputHash: attempt.inputHash },
                request.approval,
              );
            if (signal?.aborted || expired) {
              const event = recordOutcome(snapshot, item, {
                status: "denied",
                reason: expired
                  ? "Approval expired before dispatch"
                  : "Cancelled before dispatch",
              });
              if (signal?.aborted) {
                item.state = "cancelled";
                delete item.blockedReason;
              } else item.blockedReason = "approval";
              await persist(snapshot, [event]);
            } else {
              attempt.dispatchedAt = new Date().toISOString();
              active.set(
                request.operationId,
                dispatch(request, item.operation).then((outcome) => ({
                  item,
                  outcome,
                })),
              );
            }
          }
          if (!active.size) {
            // Propagate blocking through dependents that were visited before their parents.
            if (events.length) continue;
            await reportRecovery(snapshot);
            return snapshot;
          }
          const completion = await waitForCompletion(active.values(), signal);
          if (!completion) continue;
          const { item, outcome } = completion;
          active.delete(item.operation.id);
          await persist(snapshot, [recordOutcome(snapshot, item, outcome)]);
        }
      } finally {
        // Journal failure stops further scheduling. Keep the lock while existing calls settle.
        await Promise.allSettled(active.values());
      }
    });
  }

  async function reconcile(workflowId: string, operationId: string) {
    return executor.run(workflowId, async () => {
      const snapshot = await load(workflowId);
      await restore(snapshot);
      const item = snapshot.operations.find(
        ({ operation }) => operation.id === operationId,
      );
      const attempt = snapshot.attempts.find(
        ({ id }) => id === item?.currentAttemptId,
      );
      if (!item || item.state !== "unknown" || !attempt)
        throw new Error("No unknown outcome to reconcile");
      const { providerOrigin } = item.operation;
      const declared = operationContract(item.operation)?.verification;
      const mapping = declared
        ? { action: declared.operation, lookupField: declared.lookupField }
        : lookups.find(
            (candidate) =>
              candidate.providerOrigin === providerOrigin &&
              candidate.operationAction === item.operation.action,
          );
      if (!mapping || mapping.action === item.operation.action)
        throw new Error("No verification mapping for this operation");
      const action = findAction({ ...item.operation, action: mapping.action });
      const lookup = action && own(action.input, mapping.lookupField);
      if (lookup?.type !== "string")
        throw new Error("Verification mapping is not allowlisted");
      let outcome: Outcome;
      try {
        const result = await adapter.verify({
          workflowId,
          revision: snapshot.plan.revision,
          operationId,
          providerOrigin,
          action: mapping.action,
          lookupField: mapping.lookupField,
          originalRequestId: attempt.requestId,
        });
        outcome =
          result.status === "pending_approval" || result.status === "denied"
            ? { status: "unknown", reason: "Verification did not run" }
            : checkOutcome(item.operation, attempt.requestId, result);
      } catch {
        outcome = {
          status: "unknown",
          reason: "Verification ended without evidence",
        };
      }
      await persist(snapshot, [recordOutcome(snapshot, item, outcome)]);
      await reportRecovery(snapshot);
      return snapshot;
    });
  }

  async function reportRecovery(snapshot: WorkflowSnapshot) {
    const preserved = snapshot.operations.filter(
      ({ state }) => state === "succeeded",
    );
    const reserved = snapshot.operations.filter(
      ({ state }) => state === "succeeded" || state === "unknown",
    );
    const spent = reserved.reduce(
      (total, { operation }) => total + (operation.cost?.amountMinor ?? 0),
      0,
    );
    const budget = snapshot.plan.constraints.budgetMinor;
    const events: EventData[] = [];
    for (const item of snapshot.operations) {
      if (item.state !== "failed") continue;
      const attempt = snapshot.attempts.find(
        ({ id }) => id === item.currentAttemptId,
      );
      if (!attempt || attempt.recoveryReported) continue;
      attempt.recoveryReported = true;
      events.push({
        type: "recovery_required",
        payload: {
          revision: snapshot.plan.revision,
          failedOperationId: item.operation.id,
          reason: "provider_confirmed_non_execution",
          preservedIds: preserved.map(({ operation }) => operation.id),
          blockedIds: snapshot.operations
            .filter(({ state }) => state === "blocked")
            .map(({ operation }) => operation.id),
          allowedActions: ["replace"],
          receipts: preserved.flatMap(({ operation, receipt }) =>
            receipt
              ? [{ operationId: operation.id, receiptId: receipt.receiptId }]
              : [],
          ),
          remainingBudgetMinor: budget === undefined ? null : budget - spent,
        },
      });
    }
    if (events.length) await persist(snapshot, events);
  }

  async function proposeReplacement(
    workflowId: string,
    revision: number,
    failedOperationId: string,
    replacement: unknown,
  ) {
    return executor.run(workflowId, async () => {
      const snapshot = await load(workflowId);
      await restore(snapshot);
      if (snapshot.compensationRequested || snapshot.plan.revision !== revision)
        throw new Error("Stale or closed workflow revision");
      const item = snapshot.operations.find(
        ({ operation }) => operation.id === failedOperationId,
      );
      if (item?.state !== "failed")
        throw new Error(
          "Only an authoritatively failed operation can be replaced",
        );
      const candidate = validate({
        ...snapshot.plan,
        revision: revision + 1,
        operations: snapshot.plan.operations.map((operation) =>
          operation.id === failedOperationId ? replacement : operation,
        ),
      });
      const updated = candidate.operations.find(
        ({ id }) => id === failedOperationId,
      );
      if (!updated)
        throw new Error("Replacement must preserve the logical operation ID");
      snapshot.plan = candidate;
      item.operation = updated;
      item.state = "pending";
      item.requiresApproval = true;
      delete item.currentAttemptId;
      delete item.blockedReason;
      await persist(snapshot, [
        {
          type: "replacement_accepted",
          payload: {
            operationId: failedOperationId,
            revision: candidate.revision,
          },
        },
      ]);
      return snapshot;
    });
  }

  function compensationDetails(item: OperationSnapshot) {
    const contract = operationContract(item.operation)?.compensation;
    if (
      !contract?.verification ||
      !item.receipt ||
      contract.operation === item.operation.action ||
      contract.verification.operation === contract.operation ||
      contract.verification.operation === item.operation.action
    )
      return;
    const operation = { ...item.operation, action: contract.operation };
    delete operation.cost;
    const action = findAction(operation);
    const lookup = findAction({
      ...operation,
      action: contract.verification.operation,
    });
    if (
      !action ||
      own(action.input, contract.receiptField)?.type !== "string" ||
      !lookup ||
      own(lookup.input, contract.verification.lookupField)?.type !== "string"
    )
      return;
    const input = { [contract.receiptField]: item.receipt.receiptId };
    if (
      Object.entries(action.input).some(
        ([field, info]) => info.required && !Object.hasOwn(input, field),
      )
    )
      return;
    return { operation, input, verification: contract.verification };
  }

  async function verifyCompensation(
    snapshot: WorkflowSnapshot,
    item: OperationSnapshot,
    attempt: WorkflowSnapshot["attempts"][number],
    details: NonNullable<ReturnType<typeof compensationDetails>>,
  ): Promise<Outcome> {
    try {
      const result = await adapter.verify({
        workflowId: snapshot.plan.id,
        revision: snapshot.plan.revision,
        operationId: item.operation.id,
        providerOrigin: details.operation.providerOrigin,
        action: details.verification.operation,
        lookupField: details.verification.lookupField,
        originalRequestId: attempt.requestId,
        purpose: "compensation",
      });
      const outcome = checkOutcome(
        details.operation,
        attempt.requestId,
        result,
      );
      return outcome.status === "denied" ||
        outcome.status === "pending_approval"
        ? { status: "unknown", reason: "Compensation verification did not run" }
        : outcome;
    } catch {
      return {
        status: "unknown",
        reason: "Compensation verification unavailable",
      };
    }
  }

  async function recordCompensation(
    snapshot: WorkflowSnapshot,
    item: OperationSnapshot,
    outcome: Outcome,
  ) {
    item.state =
      outcome.status === "succeeded" ? "compensated" : "compensation_failed";
    if (outcome.status === "succeeded") delete item.blockedReason;
    else item.blockedReason = outcome.status;
    await persist(snapshot, [
      {
        type: "compensation_outcome",
        payload: {
          operationId: item.operation.id,
          status: outcome.status,
        },
      },
    ]);
  }

  async function compensateItem(
    snapshot: WorkflowSnapshot,
    item: OperationSnapshot,
  ) {
    const details = compensationDetails(item);
    if (!details) {
      item.state = "compensation_failed";
      item.blockedReason = "unsupported";
      await persist(snapshot, [
        {
          type: "compensation_blocked",
          payload: { operationId: item.operation.id, reason: "unsupported" },
        },
      ]);
      return;
    }
    const { operation, input } = details;
    const inputHash = await hashInput(input);
    const approval = await obtainApproval(
      snapshot,
      operation,
      input,
      inputHash,
    );
    if (!approval) {
      item.blockedReason = "approval";
      await persist(snapshot, [
        {
          type: "compensation_blocked",
          payload: { operationId: item.operation.id, reason: "approval" },
        },
      ]);
      return;
    }
    const attempt: WorkflowSnapshot["attempts"][number] = {
      kind: "compensation",
      id: crypto.randomUUID(),
      operationId: item.operation.id,
      requestId: crypto.randomUUID(),
      inputHash,
      approval,
      intendedAt: new Date().toISOString(),
    };
    item.state = "compensating";
    item.compensationAttemptId = attempt.id;
    snapshot.attempts.push(attempt);
    await persist(snapshot, [
      {
        type: "compensation_intended",
        payload: { operationId: item.operation.id, attemptId: attempt.id },
      },
    ]);
    const request: CompensationRequest = {
      workflowId: snapshot.plan.id,
      revision: snapshot.plan.revision,
      operationId: item.operation.id,
      attemptId: attempt.id,
      providerOrigin: operation.providerOrigin,
      action: operation.action,
      requestId: attempt.requestId,
      originalReceipt: item.receipt!,
      input,
      approval,
    };
    if (!approvalMatches({ ...request, inputHash }, approval)) {
      attempt.outcome = {
        status: "denied",
        reason: "Approval expired before compensation",
      };
      item.state = "succeeded";
      item.blockedReason = "approval";
      await persist(snapshot, [
        {
          type: "compensation_blocked",
          payload: { operationId: item.operation.id, reason: "approval" },
        },
      ]);
      return;
    }
    attempt.dispatchedAt = new Date().toISOString();
    try {
      attempt.outcome = checkOutcome(
        operation,
        request.requestId,
        await adapter.compensate(structuredClone(request)),
      );
    } catch {
      attempt.outcome = {
        status: "unknown",
        reason: "Compensation ended without a verified outcome",
      };
    }
    if (
      attempt.outcome.status === "succeeded" ||
      attempt.outcome.status === "unknown"
    ) {
      attempt.verificationOutcome = await verifyCompensation(
        snapshot,
        item,
        attempt,
        details,
      );
    }
    await recordCompensation(
      snapshot,
      item,
      attempt.verificationOutcome ?? attempt.outcome,
    );
  }

  async function requestCompensation(workflowId: string) {
    return executor.run(workflowId, async () => {
      const snapshot = await load(workflowId);
      await restore(snapshot);
      if (!snapshot.compensationRequested) {
        snapshot.compensationRequested = true;
        for (const item of snapshot.operations) {
          if (
            item.state === "pending" ||
            item.state === "ready" ||
            (item.state === "blocked" && !item.currentAttemptId)
          )
            item.state = "cancelled";
        }
        await persist(snapshot, [
          {
            type: "compensation_requested",
            payload: { revision: snapshot.plan.revision },
          },
        ]);
      }

      const items = new Map(
        snapshot.operations.map((item) => [item.operation.id, item]),
      );
      const dependents = new Map(
        snapshot.operations.map(({ operation }) => [
          operation.id,
          [] as OperationSnapshot[],
        ]),
      );
      for (const item of items.values()) {
        for (const parent of item.operation.dependsOn)
          dependents.get(parent)!.push(item);
      }
      const remaining = new Map(
        [...dependents].map(([id, children]) => [id, children.length]),
      );
      const reverse = [...items.values()].filter(
        ({ operation }) => remaining.get(operation.id) === 0,
      );
      for (const item of reverse) {
        for (const parent of item.operation.dependsOn) {
          const count = remaining.get(parent)! - 1;
          remaining.set(parent, count);
          if (!count) reverse.push(items.get(parent)!);
        }
        if (item.state !== "succeeded") continue;
        if (
          dependents
            .get(item.operation.id)!
            .some(
              ({ state }) =>
                state === "succeeded" ||
                state === "unknown" ||
                state === "compensation_failed",
            )
        ) {
          if (item.blockedReason !== "dependent_compensation") {
            item.blockedReason = "dependent_compensation";
            await persist(snapshot, [
              {
                type: "compensation_blocked",
                payload: {
                  operationId: item.operation.id,
                  reason: item.blockedReason,
                },
              },
            ]);
          }
          continue;
        }
        await compensateItem(snapshot, item);
      }
      return snapshot;
    });
  }

  async function reconcileCompensation(
    workflowId: string,
    operationId: string,
  ) {
    return executor.run(workflowId, async () => {
      const snapshot = await load(workflowId);
      await restore(snapshot);
      const item = snapshot.operations.find(
        ({ operation }) => operation.id === operationId,
      );
      const attempt = snapshot.attempts.find(
        ({ id }) => id === item?.compensationAttemptId,
      );
      if (
        !item ||
        item.state !== "compensation_failed" ||
        item.blockedReason !== "unknown" ||
        !attempt
      ) {
        throw new Error("No unknown compensation to reconcile");
      }
      const details = compensationDetails(item);
      if (!details)
        throw new Error("Compensation verification is not configured");
      attempt.verificationOutcome = await verifyCompensation(
        snapshot,
        item,
        attempt,
        details,
      );
      await recordCompensation(snapshot, item, attempt.verificationOutcome);
      return snapshot;
    });
  }

  return {
    register,
    getSnapshot: (workflowId: string) => storage.load(workflowId),
    restoreWorkflow: (workflowId: string) =>
      executor.run(workflowId, async () => {
        const snapshot = await load(workflowId);
        await restore(snapshot);
        return snapshot;
      }),
    start: run,
    resume: run,
    reconcile,
    proposeReplacement,
    requestCompensation,
    reconcileCompensation,
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
