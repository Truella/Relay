# Phase 3 recovery and compensation

`createRelay` accepts an optional host approval callback and provider-origin
recovery contracts. The contracts use the Relay 0.1 schema and are separate
from the nsDeploy manifest. Verification capabilities must be allowlisted.
A missing record stays unknown unless the provider supplies authoritative
non-execution evidence through its configured decoder.

- The scheduler publishes a durable `recovery_required` event after it records
  a definitive failure. The host receives the current revision, affected and
  preserved operations, sanitized receipt IDs, and remaining budget. The
  sample integration explicitly invokes the coordinator with this context.
  `proposeReplacement` accepts a single failed operation and validates the
  entire revised plan. The replacement keeps its logical ID, receives a new
  attempt and request ID, and requires fresh approval before dispatch.
- Host approvals carry a revision, action, origin, canonical input hash,
  expiry, and an opaque reference. Relay checks them before dispatch and
  stores only those fields. Provider-side confirmation remains enforced by
  the official bridge.
- Compensation freezes future forward dispatch and processes eligible
  commitments in reverse dependency order. A compensation contract needs
  both a cancellation capability and a status capability. A failed, unknown,
  or unsupported reversal blocks its predecessors. The original receipt and
  compensation evidence remain separate. Unknown reversals are reconciled
  explicitly by request ID through `reconcileCompensation`.
- `createNsDeployAdapter` loads `actions.js` and `action-transport.js` from the
  host-served runtime directory. Deploy the exact source revision
  `58e5f31f1ab279c918cc091f394a479c7703526c`; the test runner verifies the
  checkout and runtime tree. The adapter checks the configured revision at
  initialization. The host owns asset integrity when serving those modules.
  The registry is private to the adapter, and action and effect declarations
  are checked against the discovered catalog. The pinned registry adds the
  `:0` suffix to single-action request IDs. The adapter translates it at the
  runtime boundary and distinguishes the current lookup invocation from
  the original write.
- Runtime prompts are serialized within an adapter instance. A declined
  first-party popup still produces an ambiguous runtime receipt. Relay records
  it as unknown and requires a status lookup before changing its classification.
  A decline before dispatch is represented separately.

## Verification

Run the Phase 2 checks and the isolated runtime integration with a pinned
nsDeploy source checkout and Playwright Chromium:

```sh
NSDEPLOY_DIR=/path/to/pinned/nsdeploy pnpm test:runtime
```

Set `CHROMIUM` to use an installed Chromium executable. The test uses actual
Chromium, the official runtime, two loopback origins, provider-side popup
confirmation, a synthetic provider endpoint, and SQLite transaction records.
It scripts the coordinator's recovery reply for repeatability. Live-model
behavior remains a Phase 6 check.

| Gate | Coverage                                                                                                                                                             |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V10  | Definitive provider rejection preserves earlier success and blocks dependents.                                                                                       |
| V11  | Invalid revision, budget or origin is rejected. A valid replacement requires fresh approval, journals a new attempt, and feeds the updated binding to the dependent. |
| V12  | Inconclusive lookup leaves an unknown write untouched. The browser test reconciles a committed request whose response was lost.                                      |
| V13  | Stale or missing approval prevents dispatch. A declined provider popup produces zero provider writes.                                                                |
| V14  | Reversals run from dependents to predecessors and each cancellation is verified by reading provider state.                                                           |
| V15  | Unsupported, failed, and uncertain reversals report partial compensation and preserve affected predecessor commitments.                                              |

Provider sites and deployment remain outside Phase 3. The exported nsDeploy
source helper remains pinned, and the Devpost rules check remains a Phase 7
submission item.
