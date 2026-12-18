# Relay | Validation and acceptance specification
Version 0.1 • All execution checks initially NOT RUN

## Evidence rules
Documentation and source inspection support feasibility, not runtime proof. Record date, commit, environment, commands, observed output and provider record evidence for each test. Status: NOT RUN / PASS / FAIL / BLOCKED. Do not substitute screenshots or mocked adapter results for real integration tests. Deterministic mock LLM is acceptable for reproducibility when actual runtime and provider operations execute. No real bookings or payments.

## Phase 0 go/no-go
| ID | Test | Pass condition |
|---|---|---|
| V01 | Runtime boot and cross-origin network load | Official pinned runtime loads provider network from distinct origin using required consent. |
| V02 | Real protected write | Relay adapter invokes provider through runtime; provider DB contains matching receipt and stable request ID. |
| V03 | Bypass and consent | Coordinator cannot directly dispatch protected write; denied approval causes zero provider writes. |
| V04 | Dependency and recovery handoff | A succeeds, B fails, C never dispatched; host invokes coordinator with structured context, replacement accepted, C runs once and A remains once. |
| V05 | Unknown outcome | Provider commits then drops response; Relay records unknown, verifies original request, no second booking. |
| V08 | Reload spike | Journal restores prior state and reconciles in-flight operation without duplicate dispatch. |

If any gate fails, record exact limitation and try documented adapter hooks or minimal runtime extension. Do not proceed to full UI until compliant path is demonstrated. User decision required if architecture changes materially.

## Core and integration acceptance
| ID | Scenario | Required result |
|---|---|---|
| V06 | Invalid plans | Reject cycles, duplicate IDs, missing dependencies, invalid bindings, unauthorized actions and invalid budget. |
| V07 | Parallel scheduling | Independent A/B overlap under limit; C starts only after both verified success; combined commitments respect budget. |
| V08 | Durable reload | Close/reload browser after intent and after success; restore journal, preserve success, reconcile ambiguity. |
| V09 | Duplicate dispatch and storage | Concurrent start/resume calls and second tab cannot create duplicate active attempt; failed journal write prevents dispatch. |
| V10 | Definitive failure | Provider explicitly rejects before commit; mark failed, preserve successful branches, block dependents. |
| V11 | Replacement | Revised plan retains successful receipt, validates new price and outputs, obtains required approval, uses new attempt ID and updated ride address. |
| V12 | Unknown remains unknown | Verification unavailable/inconclusive; no automatic write retry or dependent release. |
| V13 | Approval and revision | Denied/stale approval prevents write; changed price/input/origin requires new applicable consent. |
| V14 | Compensation | Approved cancellation runs in reverse dependency order, verifies provider state; no claim of refund without evidence. |
| V15 | Partial compensation | Unsupported, failed or uncertain cancellation is reported accurately; no false all-cancelled status. |
| V16 | Independent provider state | Three origins, independent databases, actual persistent receipts; manual and agent UI reflect same state. |
| V17 | Provider idempotency | Same request ID and payload returns same receipt; changed payload rejected; atomic inventory/ledger commit. |
| V18 | Session isolation | Fault toggles and reset affect only current synthetic session; other session records untouched. |
| V19 | Normal trip UX | User reviews plan, approvals and verified receipts; committed total correct; ride gets actual outputs. |
| V20 | Failure UX | Hotel failure visible, flight preserved, ride blocked, agent alternative and approval visible, final trip complete. |
| V21 | Accessibility | Keyboard-only flow, readable status labels, focus handling, reduced motion, mobile layout and textual graph alternative. |
| V22 | Developer install | Clean sample imports built SDK/tarball, initializes adapter, registers plan and receives events using docs. |
| V23 | Security review | No exposed secrets, unsafe arbitrary dispatch, cross-session leakage or bypass in configured managed path. |
| V24 | Deployed smoke test | Public HTTPS origins load; actual cross-origin demo and record links work in clean browser. |
| V25 | Submission evidence | Source/docs, demo video, verified rules/deadline, known limitations and reproducible instructions available. |

## Canonical fixtures
Normal: flight ₦180,000, hotel ₦120,000, ride ₦25,000, budget ₦350,000. Alternative hotel ₦135,000 gives ₦340,000 total. Values are synthetic. Flight output includes arrival time/location and reservation ID; hotel output includes address and reservation ID; ride input binds both. Set concurrency two for independent bookings only when dates and costs validated.

Failure fixtures: hotel unavailable before commit; airline commits then connection lost; verification pending/unavailable; browser reload after intent; replacement exceeds budget; user denies approval; non-cancellable flight; cancellation commits but response lost; stale plan revision; duplicate resume; invalid output address. Use deterministic session-scoped fault injection and provider ledger assertions.

## Test layers
Vitest: state transitions, DAG, policy, scheduler, journal interface, replacement and compensation ordering. Adapter contract suite: typed outcomes, approval scope, stable IDs, error classification. Playwright: real runtime, distinct origins, actual provider persistence, reload, concurrency, approval, session isolation and UX. Manual: screen reader/keyboard, deployed links, package install, docs and video. CI runs lint, typecheck, unit, build and integration where runtime dependencies available; record skipped tests explicitly.

## Release criteria
All V01–V25 are required for full intended MVP acceptance. If a criterion cannot be met, disclose and obtain user decision before calling submission ready. Live LLM mode and public npm publication are conditional; deterministic agent mode and installable local package must be clearly described, and official eligibility verified. No claim of universal recovery, permanent browser durability, atomic rollback or production readiness. Technical scores from ideation are estimates, not test evidence.

## Evidence log template
Test ID | status | commit | environment/origins | command | expected | observed | evidence path | blocker/next action.

## Demo outline
0–15s: show failed hotel and preserved flight with blocked ride. 15–45s: show recovery event, alternative proposal and approval, resume with actual provider receipts. 45–75s: show unknown booking verification without duplicate write. 75–100s: explain installable SDK, independent origins and runtime adapter; show source/docs. Remaining time: limitation and close. Timing is proposed; confirm official video rules. Record real execution, not a fabricated animation.
