# Relay | Technical requirements and architecture
Version 0.1 • Proposed implementation baseline

## 1. Architecture and trust boundaries
Host application → coordinating agent (plan/replan) → Relay core (validate/schedule/journal/recover) → Agentic Web adapter (runtime dispatch/consent) → independent provider capabilities → provider databases. Results return through adapter to journal and UI. Read-only discovery can occur outside managed writes. Protected writes must be unavailable through bypass paths in the configured application. Relay does not claim control over arbitrary websites or other agents. Peer agent definitions may execute in caller browser; remote business effects remain provider-owned.

Use Saga-style compensation, not distributed atomic transactions. Deterministic core has no LLM dependency. Agent is explicitly reinvoked by host on recovery; no assumption of automatic LLM continuation. Runtime approval mechanisms remain authoritative.

## 2. Stack and asset inventory
| Asset | Purpose / decision |
|---|---|
| TypeScript | Core, adapters, apps; strict mode |
| pnpm workspaces | Monorepo, local package linking, lockfile |
| Node.js LTS | Tooling; pin compatible version after runtime spike |
| tsup | SDK bundling and declarations; ESM first, CJS only if needed |
| Next.js + React | Playground, provider sites, docs |
| Tailwind CSS | Responsive UI styling |
| React Flow (@xyflow/react) | Dependency visualization; textual fallback |
| IndexedDB + Dexie | Browser journal, transactions, schema migrations |
| Zod | Proposed runtime validation of untrusted plans/contracts; use runtime-compatible JSON Schema at boundary |
| Vitest | Core unit and adapter contract tests |
| Playwright | Real browser cross-origin and reload tests |
| Supabase Postgres | Proposed hosted provider persistence; separate projects or isolated databases/credentials; local SQLite alternative only with persistent host |
| nsDeploy / official runtime | Agent network loading, invocation, action dispatch and approvals; pin audited revision |
| Git/GitHub | Public source, issues, CI |
| GitHub Actions | Proposed lint/typecheck/test/build CI |
| npm | Optional public distribution; local tarball/workspace fallback |
| ESLint / Prettier | Proposed consistent lint and formatting |
| Lucide React | Proposed accessible UI icons |
| CSS/system fonts | No external font or stock asset dependency required |
| Synthetic seed data | Flights, hotels, rides, prices, availability, cancellation rules |
| Provider manifests and recovery metadata | Versioned network definitions and optional Relay contract |
| README, docs, demo video | Developer onboarding and submission evidence |

Do not add Zustand, Redis, queues, vector DB, auth service or another LLM framework unless a documented blocker warrants it. React local state and SDK subscriptions suffice. Live model credentials are server-side only where runtime permits; deterministic mock mode for repeatable tests. Exact versions chosen after compatibility checks and committed lockfile. Hosting: independent HTTPS origins; select platform compatible with runtime and persistent DB after spike. Never use ephemeral serverless filesystem for SQLite.

## 3. Repository
```
packages/core/           # framework-independent engine, types, storage interfaces
packages/agentic-web/    # runtime adapter, action mappings, recovery handoff
apps/playground/         # host, demo controls, graph, approvals
apps/airline/            # provider UI, API, agent network
apps/hotel/
apps/transport/
apps/docs/               # may be static Markdown site
 tests/integration/      # browser and provider tests
 tests/conformance/      # adapter/safety contracts
```
Optional packages/react only after MVP. Keep provider databases and credentials separate. Shared UI utilities may be extracted only if useful. Package names @relay/core and @relay/agentic-web are illustrative; check npm scope ownership. License proposed MIT, subject to dependency license review.

## 4. Core modules and interfaces
Workflow validator: schema, unique IDs, acyclic graph, known dependencies, typed bindings, allowed actions, constraints. Scheduler: bounded concurrency, eligibility, durable dispatch reservation, no duplicate active attempt. Journal: append events and update materialized state atomically. Outcome verifier: invoke declared read capability, classify evidence. Recovery engine: emit structured context, validate replacement revisions. Policy evaluator: approvals, budgets, capability allowlist, compensation restrictions. Adapter: runtime-specific communication only.

Illustrative interfaces (not existing runtime APIs):
```ts
type OperationState = 'pending'|'ready'|'running'|'succeeded'|'failed'|'unknown'|'blocked'|'compensating'|'compensated'|'compensation_failed';
interface Operation {
  id: string; providerOrigin: string; action: string;
  dependsOn: string[]; input: Record<string, unknown>;
  bindings: Record<string, { operationId: string; outputPath: string }>;
  recoveryContractVersion?: string;
}
interface WorkflowPlan {
  id: string; revision: number; operations: Operation[];
  constraints: { currency?: string; budgetMinor?: number; maxConcurrency: number };
}
interface Adapter {
  dispatch(request: DispatchRequest): Promise<Outcome>;
  verify(request: VerificationRequest): Promise<Outcome>;
  compensate(request: CompensationRequest): Promise<Outcome>;
}
// Request/outcome types are specified below; implement in phase 1.
```
Public SDK target: createRelay({adapter, storage, policies}); register(plan); start(id); getSnapshot(id); subscribe(listener); proposeReplacement(id, revision, patch); resume(id); requestCompensation(id); reconcile(id). Async methods return typed results; approvals are mediated by host/runtime, not boolean bypass flags. Expose adapter conformance suite and injectable in-memory storage for tests.

## 5. Data model
Workflow: id, revision, status, constraints, createdAt, updatedAt. Operation: logical ID, workflow ID, revision, provider origin, action, dependencies, bindings, state, current attempt ID, verified output/receipt, blocked reason. Attempt: unique attempt ID, logical ID, stable provider request ID, input hash, approval reference, dispatch timestamp, outcome, evidence. Event: monotonically ordered sequence per workflow, event ID, timestamp, type, actor, sanitized payload. Approval: scope (origin/action/input hash/revision), expiry, runtime reference. Recovery proposal: failed logical ID, replacement mapping, revised cost, expected outputs, approval status. Store schema version and migrate explicitly. Currency values use integer minor units.

DispatchRequest includes workflow/revision, operation/attempt IDs, provider origin/action, validated input, stable correlation ID, approval reference. Outcome discriminated union: succeeded with receipt and validated output; failed with authoritative non-execution evidence; unknown with reason; pending approval/denied as non-dispatched outcomes. Transport errors after possible dispatch default unknown. Verification request includes original correlation ID and provider mapping. Compensation request includes original receipt, declared action and fresh approval. Never classify an HTTP error alone as definitive failure.

## 6. Execution semantics
1. Validate plan and resolve available inputs. Reject cycles and missing references. Budget check includes confirmed and reserved in-flight commitments; do not parallelize if combined cost is uncertain or exceeds budget.
2. Atomically claim eligible operation and persist intent before dispatch. Use a single active executor per workflow (proposed Web Locks API where supported; otherwise explicit single-tab guard, no unsafe multi-tab execution). Journal write failure prevents dispatch.
3. Obtain runtime consent, dispatch through adapter, persist evidence. A crash after intent but before recorded outcome is conservatively unknown unless non-dispatch can be proven.
4. Release dependents only when required predecessors have verified success and output bindings validate. Independent branches may continue if policy permits. Stop on cancellation request; already dispatched writes require reconciliation.
5. Emit recovery_required event with workflow/revision, failed operation, reason, preserved and blocked IDs, remaining budget, allowed recovery actions and sanitized receipts. Host invokes coordinating agent explicitly. No LLM needed for verification or state transitions.
6. Validate replacement against current revision, preserve logical ID and successful operations, create new attempt ID, invalidate affected approvals, check downstream output bindings and budget. Never replace unknown write until resolved or explicitly handled as intervention. Resume only eligible operations.
7. Compensation uses reverse topological order, fresh approval, declared provider operation and verification. If failure/unknown, report partial reversal and stop affected branches. Never imply atomic rollback.

## 7. Provider recovery contract (proposed extension, not official spec)
Separate versioned JSON document or host configuration, no modification to standard manifest required. Example:
```json
{"version":"0.1","operations":{"reserve_room":{"effect":"write","idempotency":{"supported":true,"keyField":"requestId"},"verification":{"operation":"get_reservation_status","lookupField":"requestId"},"compensation":{"operation":"cancel_reservation","receiptField":"reservationId","requiresApproval":true}}}}
```
Validate origin, action allowlist, schemas and mappings. Provider implements unique request ID constraint and transactional booking creation; repeated same ID with changed payload rejected. Verification distinguishes confirmed, authoritatively not executed, pending and unknown. A missing record alone is not necessarily definitive non-execution. Compensation is itself a write with uncertain-outcome handling. Do not automatically retry uncertain writes even if provider advertises idempotency; reconcile first and obtain required consent. Providers without contract support can be tracked but not promised automatic recovery.

## 8. Runtime integration gate
Official reference example demonstrates custom local actions, schemas and selective exposure; docs describe request identifiers and approvals. External dispatch, stable correlation, re-invocation and bypass control remain untested. First attempt explicit workflow tools (register_workflow, get_workflow_status, propose_recovery, resume_workflow, request_compensation) using official runtime mechanisms. Restrict protected raw writes from coordinator; adapter must still be authorized to invoke them. Do not assume local action registration proves cross-origin dispatch. If necessary, inspect public hooks then minimal runtime extension with pinned fork and documented diff. No direct REST shortcut presented as agentic interoperability. If gate fails, stop and report rather than silently fake integration.

## 9. Provider implementation
Each provider exposes standard agent network per pinned spec, search/read, reserve/write, status/read, cancel/write. Tables: inventory, reservations, request ledger, demo sessions. Unique request key scoped to provider/session; atomic inventory reservation and ledger commit; cancellation policy and status transitions. Manual UI shares service functions. Fault injection: definite unavailable before commit, commit then drop response, delayed response, unsupported cancellation; scoped to synthetic session, no global destructive toggle. Provider receipts include request ID, reservation ID, status, cost, relevant outputs. Ride requires verified arrival and hotel address.

## 10. Security, reliability and accessibility
Treat agent/provider content as untrusted data. Validate schemas, origins, URLs, output bindings; avoid arbitrary executable code or unrestricted network requests. Preserve runtime cross-origin consent and write approvals; never store API keys or sensitive tokens in journal. Sanitize logs, avoid personal data, isolate sessions, restrict CORS to required origins, keep service credentials server-side. Rate-limit public demo writes. Storage quota/eviction and unsupported locks must surface explicit errors. Use accessible keyboard controls, textual graph, semantic statuses, reduced motion. No real financial transactions.

## 11. References and limitations
- https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md
- https://github.com/cognizant-ai-labs/agentic-web/blob/main/examples/marrow_point_pizza_agentified/site-actions.js
- https://github.com/cognizant-ai-lab/nsdeploy
- https://cognizant-agenticweb.devpost.com/
Prior research was documentation/example inspection, not a completed runtime execution test. Proposed interfaces and contract are Relay designs, not official APIs. Confirm repository paths, revision, licensing, runtime compatibility and rules during phase 0.
