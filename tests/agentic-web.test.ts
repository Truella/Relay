import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { interpretActionResult, NSDEPLOY_REVISION } from "@relay/agentic-web";

const expected = {
  actionRef: "https://provider.example/network#reserve",
  requestId: "attempt:0",
};
const runtimeReceipt = {
  action: expected.actionRef,
  requestId: expected.requestId,
};

it("keeps the adapter pin aligned with the executable Phase 0 spike", () => {
  const source = readFileSync(
    new URL("../spikes/phase-0/check.mjs", import.meta.url),
    "utf8",
  );
  expect(source).toContain(`const revision = "${NSDEPLOY_REVISION}"`);
});

it("keeps an ambiguous runtime receipt unknown even if its text mentions denial", () => {
  const decode = vi.fn();
  const receipt = {
    ...runtimeReceipt,
    status: "unknown",
    error: "User declined; action not started.",
  };
  expect(interpretActionResult([receipt], expected, decode).status).toBe(
    "unknown",
  );
  expect(decode).not.toHaveBeenCalled();
});

it("recognizes the registry's pre-dispatch cancellation", () => {
  expect(interpretActionResult(null, expected, vi.fn()).status).toBe("denied");
});

it("keeps malformed or mismatched receipts unknown", () => {
  const receipt = { ...runtimeReceipt, status: "succeeded", result: {} };
  const decode = vi.fn(() => {
    throw new Error("invalid provider result");
  });
  expect(interpretActionResult([receipt], expected, decode).status).toBe(
    "unknown",
  );
  expect(
    interpretActionResult(
      [receipt],
      { ...expected, requestId: "other:0" },
      decode,
    ).status,
  ).toBe("unknown");
  expect(decode).toHaveBeenCalledTimes(1);
});

it("accepts business outcomes from the provider decoder after runtime correlation", () => {
  const receipt = {
    ...runtimeReceipt,
    status: "succeeded",
    result: { outcome: "rejected" },
  };
  const decoded = {
    status: "failed",
    reason: "unavailable",
    nonExecutionEvidence: receipt.result,
  } as const;
  expect(interpretActionResult([receipt], expected, () => decoded)).toEqual(
    decoded,
  );
  const confirmed = {
    status: "succeeded",
    receipt: { requestId: "attempt:0", receiptId: "reservation", evidence: {} },
    output: {},
  } as const;
  expect(interpretActionResult([receipt], expected, () => confirmed)).toEqual(
    confirmed,
  );
  expect(
    interpretActionResult([receipt], expected, () => ({
      ...confirmed,
      receipt: { ...confirmed.receipt, requestId: "other:0" },
    })).status,
  ).toBe("unknown");
});
