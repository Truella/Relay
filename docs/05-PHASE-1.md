# Phase 1 workspace and contracts

Relay uses Node.js 24.22.3 and pnpm 11.25.0. Install and run the same checks as CI from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm build
```

- `@relay/core` exports TypeScript contracts, plan schemas and a validator. It depends on Zod and has no nsDeploy, framework or provider database imports.
- `@relay/agentic-web` exports the accepted nsDeploy source revision and single-action receipt interpretation. The packages have ESM and declaration exports for workspace consumers.
- `tests/support` contains the in-memory adapter and storage fixtures. The storage interface requires a single atomic commit for sequence comparison, event append and snapshot update.

## Validation decisions

The host supplies an exact origin/action allowlist with input types and guaranteed output field paths. The validator checks each binding against a declared predecessor and a compatible input type. Bindings use dot-separated object fields. An integer can feed a number input. Literal inputs and bindings cannot populate the same field. Runtime schemas still govern action dispatch. Validation of values received from a provider belongs at that boundary.

Plans with budgets require one currency and a same-currency explicit cost for every operation. A free operation can declare zero. Costs use nonnegative safe integer minor units, and the aggregate uses exact integer arithmetic. Scheduler reservations and revision-aware revalidation belong to later phases.

## Runtime baseline

The [Phase 0 spike](../spikes/phase-0/README.md) remains executable. Its [accepted log](../spikes/phase-0/evidence/run.log) and [SQLite evidence](../spikes/phase-0/evidence/provider.sqlite) are stored alongside it. The SQLite file contains synthetic provider records.

Production runtime-specific integration belongs in the Agentic Web adapter. Phase 3 wires the adapter to the pinned nsDeploy helpers used in Phase 0, with a Relay-owned protected action registry separate from the coordinator and first-party provider confirmation on writes. The SDK will verify through provider capabilities. The database is owned by the provider fixture.

A matching runtime transport receipt still needs a provider-specific decoder to establish a business outcome. The adapter preserves ambiguous receipts as unknown, even when the upstream error text indicates a user declined. A null result from the registry's initial review is a pre-dispatch denial. Phase 3 must preserve the same distinction during recovery and reconciliation.

Keep deterministic model replies in integration tests. Phase 6 includes a separate live-model run through the configured runtime and synthetic providers. Devpost rules and eligibility remain a Phase 7 submission item. The Phase 0 request received a proxy HTTP 403.

## Phase boundary

Phase 1 covers the workspace and the V06 invalid-plan gate. Scheduling, journaling, persistent browser storage and recovery execution remain in their assigned phases. The memory storage fixture exercises the compare-and-commit interface only. The Phase 0 localStorage journal remains scoped to its browser check.
