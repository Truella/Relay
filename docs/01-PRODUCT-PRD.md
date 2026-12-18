# Relay | Product requirements
Version 0.1 • Hackathon MVP • December 2026

## 1. Product definition
Relay is an open-source, browser-oriented TypeScript SDK for dependency-aware execution and recovery of workflows across independent agentic websites. It is infrastructure, not a travel startup, chatbot, LLM provider, universal undo button or replacement for WebMCP or the Open Agentic Web runtime. The SDK is the product; the Playground and three provider sites prove it works.

WebMCP exposes structured website capabilities to agents. The Open Agentic Web extends this to interoperable agent networks loaded from independent origins. Relay adds reliable execution of explicitly registered workflows: preserve successful operations, enforce dependencies, reconcile uncertain outcomes and coordinate recovery. The coordinating agent reasons and finds alternatives; Relay deterministically manages execution. Providers remain authoritative for their own records.

## 2. Problem and goals
A user requests a flight, hotel and airport ride. The flight succeeds, the hotel fails, and the ride requires both arrival details and a hotel address. Starting over risks duplicate commitments. A lost response may mean a booking succeeded remotely despite a local error. Browser interruption may lose conversational context. Cancellation may be impossible or incur fees.

Goals: prevent premature dependent dispatch within managed workflows; distinguish confirmed failure from uncertainty; resume without repeating verified successes; expose actual commitments and recovery options; support approved compensation; provide a reusable installable SDK and credible independent-origin demonstration. Success is measured by acceptance tests, not invented adoption metrics.

## 3. Audiences
- Integrating developer: installs SDK, supplies runtime adapter and recovery contracts, registers plans, subscribes to state and integrates approval UI.
- End user: states a goal, reviews plan and commitments, approves writes and material changes, resolves failures, sees final receipts.
- Judge/viewer: understands the problem quickly, runs a reproducible demo without setup, inspects actual provider records and source/docs.
- Provider developer: exposes agent network and business capabilities, documents verification and compensation semantics; optional Relay metadata, no mandatory Relay installation.

## 4. Product surfaces
### Playground
Default entry: concise product explanation, primary Try demo action, secondary Documentation and Source links. No mandatory signup for synthetic demo. Clearly label synthetic inventory and no real payments. Main workspace: request/goal input with example preset, scenario selector, plan review, dependency graph, operation timeline, commitment summary, recovery panel, provider links and receipt inspector. Show runtime/agent status separately from business outcome. Desktop split workspace; mobile stacked with accessible controls and textual graph alternative. Avoid decorative dashboards and invented metrics.

### Provider sites
Airline, hotel and transport each have separate deployed origins, independent data stores and agent definitions. Each has minimal search, details, reservation confirmation, lookup and cancellation UI; manual actions and agent actions share business logic. Synthetic inventory only. Each supports deterministic demo failures scoped to the demo session. A second hotel option can live on the same hotel provider; no fourth provider required. Provider record links demonstrate real persisted state, not fake status badges. No real payments, identity documents or medical data.

### Documentation
Quickstart, install/build instructions, minimal integration, adapter interface, workflow schema, recovery contract, state semantics, safety limits, example provider, troubleshooting and source/license. Publish npm package if feasible; local workspace installation is mandatory fallback. Package names are placeholders until availability checked.

## 5. Experience flows
### Developer
Read quickstart → install core and adapter → configure approved provider capabilities → define operation mappings and dependencies → initialize persistence → register plan → subscribe to events → render approvals → execute → inspect outcomes → handle recovery event → submit replacement or compensate. Developer must route protected writes through Relay; installation alone does not intercept arbitrary traffic.

### End user: normal trip
Enter goal (e.g. Abuja trip with budget ₦350,000) → agent searches providers using read-only capabilities → proposes structured plan with prices, dates, dependencies and policies → user reviews/approves as required → flight and hotel may execute concurrently if genuinely independent → ride waits for verified flight and hotel outputs → runtime requests any required write consent → show confirmed receipts and total. Example prices are synthetic: flight ₦180,000, hotel ₦120,000, ride ₦25,000.

### End user: definite failure
Hotel reports no availability → Relay records failure, preserves flight, blocks ride → emits structured recovery event → host explicitly invokes coordinating agent → agent searches alternative and proposes replacement (e.g. ₦135,000 hotel) → validate revised budget ₦340,000 and dependencies → obtain approval → execute replacement → bind new address → release ride → final summary highlights original flight retained. If no alternative, offer intervention or supported cancellation; never silently restart.

### End user: unknown outcome
Provider commits booking then response is lost → Relay marks unknown, blocks dependents → verify by stable request identifier via provider capability → if confirmed, retain receipt and continue; if authoritative non-execution established, offer permitted new attempt; if inconclusive, remain unknown and request intervention. Never automatically repeat uncertain writes.

### End user: interruption
Reload during execution → restore journal → classify in-flight writes as unknown unless durable evidence proves outcome → reconcile → show resume options. No claim of execution while browser closed or permanent browser storage durability.

### End user: compensation
User requests cancellation → inspect provider policies, fees and dependencies → show proposed reversals and irreversible commitments → obtain approval → compensate in reverse dependency order where supported → verify each result → show partial compensation honestly if any reversal fails. Cancellation is not atomic rollback.

### Judge/viewer
Open public Playground → see short explanation and seeded scenario → run failure demo → inspect graph, recovery handoff and receipts → open provider record to verify actual result → optionally run timeout/reload/compensation scenarios → read docs/source. Provide deterministic demo mode and clearly label it; live agent mode must be separately identified. Reset creates isolated session, not destructive deletion of other users' records.

## 6. Functional requirements
| ID | Requirement |
|---|---|
| P01 | Register validated structured DAG with stable logical operation IDs and typed inputs/outputs. |
| P02 | Dispatch only eligible operations; independent operations may run concurrently under configured limits. |
| P03 | Journal intent before dispatch and persist outcomes, receipts and plan revisions. |
| P04 | Distinguish pending, running, succeeded, failed, unknown, blocked and compensation states. |
| P05 | Preserve verified successes across recovery and reload. |
| P06 | Emit structured recovery context and accept validated replacement plans. |
| P07 | Verify uncertain writes using provider-supported status lookup. |
| P08 | Respect runtime authorization and user consent for writes and recovery. |
| P09 | Support approved compensation and report unsupported/failed reversals. |
| P10 | Provide independent provider records, accessible Playground and reproducible scenarios. |
| P11 | Document integration, limitations and public source. |
| P12 | Reject invalid dependencies, stale approvals, duplicate logical dispatch and bypass within configured managed path. |

## 7. UX states and rules
Plan: drafting, invalid, awaiting approval, ready. Workflow: executing, waiting for approval, recovery required, interrupted, completed, cancelled/partially compensated. Operation: pending, ready, running, succeeded, failed, unknown, blocked, compensating, compensated, compensation failed. Show reason and next action for each nonterminal state. Unknown is not failed. Do not use color alone; announce updates politely, support keyboard navigation, focus dialogs correctly and respect reduced motion. Display committed versus proposed cost separately. Never imply cancellation refunded money unless provider evidence says so. No optimistic success for writes.

## 8. Scope and priorities
Must: core SDK, explicit runtime adapter, workflow DAG, journal, unknown verification, selective recovery, approval, compensation, three providers, Playground, docs/tests. Should: parallel scheduling, receipt inspector, live coordinating-agent demonstration, package publication. Parallel scheduling is required for core acceptance; live inference and npm publication depend on environment/access, and any omission must be disclosed. Could: React wrapper package, richer visualization, additional domains. Excluded: universal interception, arbitrary provider compatibility, background execution, atomic distributed transactions, automatic discovery of recovery metadata, production payment integration, multi-device sync, authentication platform.

## 9. Constraints and open decisions
Workflow-first explicit integration is chosen. Runtime adapter dispatch, approval handoff and bypass prevention remain untested; phase 0 is a go/no-go gate. Travel is the selected demo domain based on prior discussion. Exact package names, visual identity, hosting and database vendor are provisional. Hackathon deadline previously reported as Jan 11 2027; verify official rules before submission. No claims of official protocol endorsement or universal safety.
