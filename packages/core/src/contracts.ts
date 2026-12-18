import type { JsonObject, Money, Operation, WorkflowPlan } from "./plan.js";

export type OperationState =
  | "pending"
  | "ready"
  | "running"
  | "succeeded"
  | "failed"
  | "unknown"
  | "blocked"
  | "cancelled"
  | "compensating"
  | "compensated"
  | "compensation_failed";

export interface ApprovalReference {
  readonly runtimeReference: string;
  readonly providerOrigin: string;
  readonly action: string;
  readonly inputHash: string;
  readonly revision: number;
  readonly expiresAt: string;
}

export interface Receipt {
  readonly requestId: string;
  readonly receiptId: string;
  readonly evidence: JsonObject;
}

export type Outcome =
  | { status: "succeeded"; receipt: Receipt; output: JsonObject }
  | { status: "failed"; reason: string; nonExecutionEvidence: JsonObject }
  | { status: "unknown"; reason: string }
  | { status: "pending_approval"; reason: string }
  | { status: "denied"; reason: string };

interface CapabilityRequest {
  workflowId: string;
  revision: number;
  operationId: string;
  providerOrigin: string;
  action: string;
}

export interface DispatchRequest extends CapabilityRequest {
  attemptId: string;
  requestId: string;
  input: JsonObject;
  approval?: ApprovalReference;
}

export interface VerificationRequest extends CapabilityRequest {
  originalRequestId: string;
  lookupField: string;
  purpose?: "compensation";
}

export interface CompensationRequest extends DispatchRequest {
  originalReceipt: Receipt;
  approval: ApprovalReference;
}

export interface Adapter {
  dispatch(request: DispatchRequest): Promise<Outcome>;
  verify(request: VerificationRequest): Promise<Outcome>;
  compensate(request: CompensationRequest): Promise<Outcome>;
}

export interface Attempt {
  id: string;
  operationId: string;
  requestId: string;
  inputHash: string;
  approval?: ApprovalReference;
  recoveryReported?: boolean;
  kind?: "compensation";
  verificationOutcome?: Outcome;
  intendedAt?: string;
  dispatchedAt?: string;
  outcome?: Outcome;
}

export interface OperationSnapshot {
  operation: Operation;
  state: OperationState;
  currentAttemptId?: string;
  compensationAttemptId?: string;
  requiresApproval?: boolean;
  receipt?: Receipt;
  output?: JsonObject;
  blockedReason?: string;
}

export interface WorkflowSnapshot {
  schemaVersion: 1;
  plan: WorkflowPlan;
  status:
    | "drafting"
    | "awaiting_approval"
    | "ready"
    | "executing"
    | "recovery_required"
    | "interrupted"
    | "completed"
    | "cancelled"
    | "partially_compensated";
  createdAt: string;
  updatedAt: string;
  operations: OperationSnapshot[];
  attempts: Attempt[];
  lastSequence: number;
  compensationRequested?: boolean;
}

export interface WorkflowEvent {
  id: string;
  workflowId: string;
  sequence: number;
  timestamp: string;
  actor: "host" | "coordinator" | "relay" | "provider" | "user";
  type: string;
  /** Sanitized event data. */
  payload: JsonObject;
}

export interface RecoveryProposal {
  workflowId: string;
  revision: number;
  failedOperationId: string;
  replacement: Operation;
  revisedCost: Money;
  expectedOutputs: string[];
  approvalStatus: "pending" | "approved" | "denied";
}

export interface StorageCommit {
  /** Null means the workflow does not exist yet. */
  expectedSequence: number | null;
  snapshot: WorkflowSnapshot;
  events: readonly WorkflowEvent[];
}

export interface WorkflowStorage {
  load(workflowId: string): Promise<WorkflowSnapshot | null>;
  /** Atomically compare the previous sequence, append events and persist the snapshot. */
  commit(change: StorageCommit): Promise<"committed" | "conflict">;
}
