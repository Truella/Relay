# Relay Phase 0 runtime proof of concept

The spike uses the official nsDeploy browser runtime at commit
`58e5f31f1ab279c918cc091f394a479c7703526c` and the Open Agentic Web
specification at commit `0cd82ff6903be79df42efb6abe1b42741f71594b`.
Both upstream repositories use Apache-2.0. The spec treats cross-origin
site actions as an optional extension. nsDeploy implements this extension
with a first-party action bridge.

- [Pinned specification](https://github.com/cognizant-ai-labs/agentic-web/blob/0cd82ff6903be79df42efb6abe1b42741f71594b/docs/worldwide_agentic_web_mvp_spec.md)
- [Pinned reference action example](https://github.com/cognizant-ai-labs/agentic-web/blob/0cd82ff6903be79df42efb6abe1b42741f71594b/examples/marrow_point_pizza_agentified/site-actions.js)
- [Pinned nsDeploy action reference](https://github.com/cognizant-ai-lab/nsdeploy/blob/58e5f31f1ab279c918cc091f394a479c7703526c/docs/actions.md)

## Run

Use Node.js 24, Chromium and Bash. Set `CHROMIUM` to the Chromium executable
if it differs from `/usr/bin/chromium`. From the Relay checkout run:

```bash
set -euo pipefail
scratch="$(mktemp -d /workspace/scratch/relay-phase0.XXXXXX)"
git clone --no-checkout https://github.com/cognizant-ai-lab/nsdeploy.git "$scratch/nsdeploy"
git -C "$scratch/nsdeploy" checkout --detach 58e5f31f1ab279c918cc091f394a479c7703526c
npm install --prefix "$scratch/browser" --cache "$scratch/npm-cache" \
  --no-audit --no-fund --ignore-scripts playwright@1.58.2
export NSDEPLOY_DIR="$scratch/nsdeploy"
export PLAYWRIGHT_MODULE="$scratch/browser/node_modules/playwright/index.mjs"
export RELAY_EVIDENCE_DIR="$scratch/evidence"
mkdir -p "$RELAY_EVIDENCE_DIR"
node spikes/phase-0/check.mjs 2>&1 | tee "$RELAY_EVIDENCE_DIR/run.log"
```

Use a fresh evidence directory on every run. The runner starts two loopback
servers on ephemeral ports and closes them when the test finishes. It prints
the request IDs, then leaves the run log and provider SQLite database in the
evidence directory. The hand-authored static fixtures use the upstream
JavaScript engine baked into the checkout. They require no site generator,
Neuro-SAN TypeScript build, Python service or model credentials.

## Integration decisions

- The coordinator loads the provider's read-only public network through
  `Engine.runTurn` and the runtime consent hook. Relay discovers protected
  capabilities separately with the same upstream
  `registerRemoteActions` helper the engine uses. A separate
  `ActionRegistry` keeps write references out of the model's catalog.
  Dispatch uses `ActionRegistry.prepare` and `execute`, with the upstream
  review interface and provider-side confirmation. This uses an upstream
  exported source helper from `runtime/action-transport.js`, so compatibility
  must be rechecked on upgrade. No runtime fork was needed.
- Each one-action dispatch persists its invocation-derived request ID in a
  single-tab localStorage journal before calling nsDeploy. The provider
  persists a transactionally linked attempt and receipt in SQLite. Only the
  provider's registered action handler calls its business endpoint. The
  provider compares request IDs and inputs before returning an existing result.
- The official browser mock handles network invocation. For V03 and V04 the
  test controls only the model response, using the approach in upstream
  `tests/actions-browser.mjs`. Runtime validation, consent, bridge traffic,
  provider persistence and status lookup all execute normally.
- The first disconnect test closed the connection before headers and observed
  repeat HTTP delivery with the same request ID. The final test drops a
  partially delivered response after committing. The provider deduplicates
  repeated delivery and Relay reconciles through the status action.
- The bridge reports provider-side cancellation as a generic `unknown`
  action receipt carrying “User declined; action not started.” The spike
  retains that receipt conservatively and checks zero provider attempts
  independently. A typed remote denial is unavailable through this path.
- The test covers a fixed three-operation workflow in a single browser tab.
  The independent A and B branches run serially. The journal uses
  localStorage for the reload gate. Parallel scheduling, multi-tab execution,
  full plan validation and IndexedDB belong to later phases. The bypass test
  covers coordinator proposals in the configured application. The fixture
  makes no claim about arbitrary JavaScript executing with host privileges.

## Recorded acceptance

Executed on 2026-12-18 against Relay base
`dbb0c35e531bb42e72c61e0bf13d41736a7f2d04` plus this spike.
Node.js 24.22.3, Chromium 156.0.8078.79, Playwright 1.58.2.
Coordinator `http://127.0.0.1:34127`, provider `http://127.0.0.1:36535`.
The command exited 0 and recorded six attempts and five reservations.

| Check | Status | Observed |
| --- | --- | --- |
| V01 | PASS | Zero peer requests after decline. Approval loaded and invoked the named provider network. |
| V02 | PASS | A's returned request ID and receipt matched the persisted SQLite row. |
| V03 | PASS | The runtime rejected a raw coordinator write proposal. Canceling first-party confirmation produced zero provider attempts. |
| V04 | PASS | The original B was rejected, C stayed blocked, and the host explicitly invoked the coordinator with recovery context. The accepted alternate B and C committed with A preserved. |
| V05 | PASS | The connection dropped after commit. Relay journaled unknown and resolved the original request by status lookup. One attempt and one reservation remained for the operation. |
| V08 | PASS (spike) | Reload interrupted an outstanding response after commit. The journal preserved A and the in-flight request ID. Status lookup reconciled the latter with one attempt and one reservation. |

The accepted [run log](evidence/run.log) and [provider database](evidence/provider.sqlite)
are checked in. The SQLite evidence contains only synthetic fixture data from
this run. The Devpost rules page returned HTTP 403 through the proxy, so event
rules and eligibility remain unverified. The runtime integration gate passed.
