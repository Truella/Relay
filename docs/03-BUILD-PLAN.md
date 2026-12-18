# Relay | Coding agent implementation plan
Version 0.1 • Execute in order

## Operating instructions
Read all four documents before editing. Inspect existing repository and preserve user changes. Product PRD defines scope; technical PRD defines architecture; validation file defines acceptance. If they conflict, stop and ask rather than inventing a requirement. Work one phase at a time; report files changed, commands run, actual test results, limitations and next gate. Never mark a test passed without execution. Do not invent runtime APIs, simulate provider success in production path, bypass consent, expose secrets or add unrelated features. Use synthetic data only. Keep core framework-independent. Commit small coherent changes if authorized; do not publish/deploy or create paid resources without permission. Keep a decision log and update docs when implementation differs. No UI polish before integration gate.

## Phase 0 — Runtime proof of concept (Dec 18–20 target)
Inspect official spec, runtime and examples; pin commit/version; record license and setup. Establish two independent local origins, a coordinator and provider with actual persisted synthetic write and status lookup. Run official runtime in deterministic mock mode. Demonstrate standard network loading, structured action results, correlation ID, consent, external dispatch via explicit adapter and denial of direct protected writes. Test three logical operations (can use one provider initially): independent A/B, C depends on both; fail B, prove C not dispatched, explicitly invoke coordinator with recovery context, accept replacement, resume without repeating A. Test commit then lost response, reload and verify. Record source paths, exact commands, logs and actual provider records. If adapter fails, investigate documented hooks or minimal pinned runtime extension. Gate: validation V01–V05 and V08 basic spike pass; otherwise stop full build and report blocker/options. No claim of runtime compatibility from mocked adapter alone.

## Phase 1 — Monorepo and core contracts (Dec 21 target)
Initialize pnpm workspace, strict TS, lint/format, Vitest, tsup, CI skeleton, package exports and sample env files. Define plan, operation, attempt, outcome, event, approval, adapter and storage interfaces. Implement schema validation, DAG cycle detection, output binding validation, origin/action allowlists and budget representation. In-memory adapter/storage for unit tests only. Gate: invalid plans rejected; packages typecheck/build; no runtime imports in core.

## Phase 2 — Scheduler and journal (Dec 22–23)
Implement state machine, dependency eligibility, bounded parallel execution, atomic intent recording, single executor guard, event subscription, Dexie schema and migrations. Persist verified receipts and attempts. On reload mark ambiguous writes unknown; never repeat successful logical operations. Implement cancellation of pending dispatch without pretending remote cancellation. Gate: V06–V09 unit and browser persistence tests; journal failure prevents dispatch.

## Phase 3 — Recovery and compensation (Dec 24–26)
Implement contract parser, status verification, structured recovery event, explicit host re-invocation, revision-aware replacement, budget checks, fresh approval references, reverse dependency compensation and partial reversal reporting. Integrate adapter from phase 0 and test real dispatch. Gate: V10–V15 pass; no automatic uncertain write retry. Document any runtime fork and adapter limitations.

## Phase 4 — Three independent providers (Dec 27–30)
Build airline, hotel, transport apps with independent origins and databases, seed inventory, agent manifests and real search/reserve/status/cancel functions. Implement transactionally unique request IDs, receipt lookup, scoped fault injection, manual UI and record links. Hotel has alternate inventory. Ride accepts verified arrival and address. Configure required cross-origin policies and consent. Gate: V16–V18; provider records independently confirm writes and cancellations. No fake payment or external booking.

## Phase 5 — Playground and developer experience (Dec 31–Jan 5)
Build product entry and workspace: goal/preset, scenario selector, plan review, graph plus textual alternative, timeline, commitment summary, recovery panel, approval controls, receipts and provider links. Connect all status to SDK snapshots, not timers or scripted badges. Deterministic demo mode clearly labeled; live mode only if configured and tested. Implement isolated reset, reload recovery, accessible responsive layout and error states. Docs quickstart and example integration. Gate: V19–V22; complete normal and failure flows from browser, no mandatory login for demo. Do not add marketing sections or React package at expense of functionality.

## Phase 6 — Hardening and documentation (Jan 6–8)
Run full unit, contract and Playwright suites against independent origins. Keep the deterministic model runs and separately validate the live model through the pinned runtime with synthetic providers and authorized credentials. Also test concurrency, duplicate dispatch, unknown outcomes, denied approvals, stale proposals, provider failures, reload, unsupported compensation and session isolation. Review secrets, CORS, storage errors, licenses and package contents. Build tarballs and install in clean sample project; publish only with authorization and available scope. Verify public docs and deployment config. Gate: all must-pass acceptance checks, actual evidence recorded. Fix blockers before adding optional features.

## Phase 7 — Submission (Jan 9–10)
Verify official deadline/rules and submission requirements. The Phase 0 Devpost request returned proxy HTTP 403. Resolve access and verify eligibility before submission. Deploy public HTTPS apps and docs with authorized credentials; run smoke tests against deployed origins. Prepare concise demo video (target under two minutes, verify rules): show actual failure/recovery immediately, explain SDK and independent providers, show unknown verification and receipt evidence if time permits, finish with source/docs. Devpost description states limitations, synthetic data and runtime integration. No invented metrics or claims of universal rollback. Gate: V23–V25; public links verified, evidence and known limitations included. Submit only with explicit user authorization.

## Scope control and fallback
Dates are planning estimates, not guarantees. If behind schedule, cut optional React package, elaborate animations, extra domains and advanced analytics first. Keep actual cross-origin dispatch, dependency enforcement, uncertain outcome reconciliation, selective recovery and honest provider evidence. If runtime integration cannot be made compliant, stop and seek decision; a standalone mock scheduler is not equivalent to the intended submission. If live inference unavailable, disclose deterministic mode and verify eligibility. If npm publication unavailable, provide installable tarball and workspace quickstart. Do not silently change database or hosting architecture.

## Phase report template
- Phase and objective
- Files changed and decisions (with rationale)
- Commands and actual results
- Acceptance IDs passed/failed/not run
- Blockers, deviations and security concerns
- Next phase readiness (go/no-go)
