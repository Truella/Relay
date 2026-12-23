# Phase 5 Playground and SDK quickstart

## Run the Playground

Use Node.js 24.22.3, pnpm 11.25.0, and the nsDeploy checkout pinned to
`58e5f31f1ab279c918cc091f394a479c7703526c`.

```sh
pnpm install --frozen-lockfile
NSDEPLOY_DIR=/path/to/nsdeploy pnpm dev:playground
```

Open the application origin printed by the launcher, normally
`http://127.0.0.1:3000`. It opens the three local provider origins on
ports 4101–4103. Browser popups must be allowed so providers can confirm
writes on their own origins. The demo uses synthetic bookings and requires
no sign-in, payment, or model credentials.

Select a normal trip, unavailable hotel, or lost flight response. Each uses
the synthetic Lagos–Abuja catalog. The default planner supports a naira
budget, afternoon or cheaper flight preferences, and the named Terrace House
and Courtyard Lodge hotels. It selects a catalog replacement within the
remaining budget. Provider writes, receipts, verification, and cancellation
use pinned nsDeploy and the actual provider services.

To use OpenAI for planning and recovery, choose the OpenAI mode and supply
your own key. The pinned nsDeploy browser runtime sends the trip goal and
relevant synthetic catalog entries to OpenAI with `gpt-4.1-mini`. Use a
synthetic goal and a key you are authorized to use. The application holds the
key in memory for the session. Relay validates selected IDs and prices
against the catalog before showing the proposal. Provider approvals still
apply to every reservation.

The normal estimate is ₦325,000. After the Garden House failure, Relay
keeps the existing flight, waits for approval of Terrace House, and releases
the ride only after the changed hotel address is verified. The alternate plan
totals ₦340,000. With a lost flight response, verify the original provider
request before resuming dependent actions.

The plan, activity, and confirmed totals are derived from persisted SDK data.
Reload restores the saved ID and converts interrupted writes to unknown
under the workflow lock. Starting a new demo selects a new namespace without
deleting prior receipts. Providers scope this namespace to the owning browser
session, and a record URL alone cannot read another session's data.

The Playground is a TypeScript browser app bundled by Vite and served by
Node HTTP. This follows the dependency-light provider decision from Phase 4.
The launcher uses loopback listeners and can sit behind a public HTTPS
proxy. See [the deployment guide](11-HTTPS-DEPLOYMENT.md). Validation
against a live model, a public deployment smoke test, and
assistive-technology review remain open.

## Install the built SDK in a clean project

Build first, then pack both workspace packages. Set `sample` to an empty,
writable directory outside the Relay checkout.

```sh
pnpm build
root="$(pwd)"
sample="$(mktemp -d)"
pnpm --filter @relay/core pack --pack-destination "$sample"
pnpm --filter @relay/agentic-web pack --pack-destination "$sample"
cp "$root/examples/quickstart/index.mjs" "$sample/index.mjs"
cd "$sample"
printf '{"name":"relay-quickstart","private":true}\n' > package.json
printf 'overrides:\n  "@relay/core": "file:./relay-core-0.0.0.tgz"\n' > pnpm-workspace.yaml
pnpm add ./relay-core-0.0.0.tgz ./relay-agentic-web-0.0.0.tgz
node index.mjs
```

The override resolves the adapter's Core dependency to the local tarball.
This example imports both installed SDK packages, configures a single-process
fixture adapter, and asserts that registration, intent, and outcome events
arrive in order. For the actual nsDeploy adapter integration, see the app's
[`tripAdapter`](../apps/playground/src/trip.ts) and
[`attach`](../apps/playground/src/main.ts). Use `BrowserJournal` as storage
and its Web Locks executor in browser hosts.

## Test the user flows

```sh
pnpm exec playwright install chromium
pnpm build
NSDEPLOY_DIR=/path/to/nsdeploy pnpm test:playground
```

Set `CHROMIUM` to use an existing Chromium executable.

- V19 verifies plan review, action approvals, all three provider records,
  the committed total, and the ride's bound arrival and address.
- V20 verifies definitive hotel failure, a blocked ride, preservation of the
  flight, structured recovery, approval of the replacement, and the updated
  address at the ride provider.
- V21 automated coverage checks keyboard navigation and denial, focus,
  textual dependency descriptions, a narrow viewport, and reduced motion.
- V22 verifies that a clean project imports the built tarballs, configures
  an adapter, registers the example, and observes the expected events.
