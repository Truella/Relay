import type { Outcome } from "@relay/core";

/** Upstream source used by the executable Phase 0 spike. */
export const NSDEPLOY_REVISION = "58e5f31f1ab279c918cc091f394a479c7703526c";

export interface ActionCorrelation {
  actionRef: string;
  requestId: string;
}

type BusinessOutcome = Extract<
  Outcome,
  { status: "succeeded" | "failed" | "unknown" }
>;

/**
 * Interpret one ActionRegistry.execute result. The host owns the protected
 * registry and supplies a decoder for the allowlisted provider's result schema.
 * Pass null only for the registry's pre-dispatch review rejection.
 */
export function interpretActionResult(
  result: unknown,
  expected: ActionCorrelation,
  decode: (result: unknown) => BusinessOutcome,
): Outcome {
  if (result === null)
    return { status: "denied", reason: "Declined before dispatch" };
  if (!Array.isArray(result) || result.length !== 1) {
    return { status: "unknown", reason: "Expected one runtime receipt" };
  }
  const receipt: unknown = result[0];
  if (
    !receipt ||
    typeof receipt !== "object" ||
    !("action" in receipt) ||
    receipt.action !== expected.actionRef ||
    !("requestId" in receipt) ||
    receipt.requestId !== expected.requestId
  ) {
    return {
      status: "unknown",
      reason: "Runtime receipt does not match the dispatch",
    };
  }
  if (
    !("status" in receipt) ||
    receipt.status !== "succeeded" ||
    !("result" in receipt)
  ) {
    return {
      status: "unknown",
      reason: "Runtime did not confirm a provider result",
    };
  }
  try {
    const outcome = decode(receipt.result);
    if (
      outcome.status === "succeeded" &&
      outcome.receipt.requestId !== expected.requestId
    ) {
      return {
        status: "unknown",
        reason: "Provider receipt does not match the dispatch",
      };
    }
    return outcome;
  } catch {
    return { status: "unknown", reason: "Provider result failed validation" };
  }
}
