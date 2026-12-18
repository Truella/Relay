# Phase 2 scheduler and journal

`createRelay` registers a validated plan and exposes `start`, `resume`,
`getSnapshot`, and `subscribe`. Pass the same `BrowserJournal` as storage and
its `executor` as the lock. The journal and lock are scoped to the same browser
origin, database name, and workflow ID. If Web Locks is unavailable, execution
fails closed. Concurrent starts or resumes receive `WorkflowBusyError`.
Subscriptions report this instance's successful commits and carry identifiers and
states. Provider payloads and input values stay out of event metadata.

- The scheduler commits request IDs, canonical input hashes, and dispatch intents
  atomically before handing work to the adapter. The plan's validated total cost
  bounds all commitments for this fixed plan. Any replan or replacement requires
  separate Phase 3 validation.
- The scheduler releases dependents after correlated receipts and declared output
  fields have been validated. It runs independent actions up to the configured
  limit. Storage failure stops further dispatch. The executor waits for handed-off
  calls to settle before releasing its lock.
- Pass an `AbortSignal` as the second argument to `start` or `resume` to
  cancel pending work. Previously dispatched calls retain their outcomes.
- On resume, any previously journaled in-flight intent becomes `unknown`.
  Verified successes retain their receipts and are never repeated.
  `reconcile(workflowId, operationId)` can call the injected adapter's verification
  method with the original request ID and an explicitly configured, allowlisted
  same-provider mapping. A missing or inconclusive receipt leaves the operation
  unknown. The production provider contract parser and runtime bridge are Phase 3.
- Dexie journal schema v1 defines snapshot and event tables. Schema v2 adds a
  unique workflow/sequence index to the event table, preserving the existing
  rows. The stored workflow snapshot format stays at v1.

## Checks

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install chromium
pnpm test:browser
```

Set `CHROMIUM` to use an existing Chromium executable. The browser suite uses
real Web Locks, IndexedDB, page reload, window closure, and separate tabs.
A deterministic adapter with a synthetic fixture ledger supplies the provider
results. The Phase 0 runtime proof remains a separate check.

| Gate | Evidence                                                                                                                                                                                             |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V06  | Existing plan validation suite rejects invalid workflows.                                                                                                                                            |
| V07  | A and B overlap under the configured limit. C receives the verified bindings only after both have completed. A smaller limit serializes dispatch and an over-budget plan is rejected.                |
| V08  | Reload restores B's interrupted intent and A's receipt. Verification uses B's original request ID. Closing and reopening retains all receipts with one delivery per operation.                       |
| V09  | Concurrent calls and a second tab are denied execution. A failed intent commit produces zero adapter calls. An IndexedDB constraint failure rolls back both the event batch and its snapshot update. |
