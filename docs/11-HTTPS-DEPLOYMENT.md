# Deploy the Relay demo over HTTPS

The checked-in deployment supports one persistent Linux host running the Relay
launcher and a reverse proxy. The Playground and providers have four distinct
HTTPS origins. Caddy terminates TLS, and all four Node listeners stay on loopback.
The synthetic provider data and signing keys stay on the host.

## Set up the host

1. Point four DNS names at the host. Allow inbound TCP 80 and 443 so Caddy can
   obtain certificates and serve the demo. Keep the Node listener ports private.
2. Install Node.js 24, pnpm 11.25.0, Git, and Caddy. Check out Relay and a separate
   nsDeploy checkout at `58e5f31f1ab279c918cc091f394a479c7703526c`.
3. Give the launcher user exclusive access to a persistent volume directory.
   Keep this directory through process restarts and deployments. It contains
   SQLite databases and the synthetic flight and hotel proof keys. Back it up
   securely. Use one launcher instance per provider data directory.
4. Build Relay with `pnpm install --frozen-lockfile` and `pnpm build`.

## Configure and run

Use real DNS names and feed the same origin and port environment to the Relay
process and Caddy service.

```sh
export RELAY_PLAYGROUND_ORIGIN=https://relay.example.com
export RELAY_AIRLINE_ORIGIN=https://airline.example.com
export RELAY_HOTEL_ORIGIN=https://hotel.example.com
export RELAY_TRANSPORT_ORIGIN=https://transport.example.com
export NSDEPLOY_DIR=/srv/nsdeploy
export RELAY_PROVIDER_DATA=/var/lib/relay/providers
node apps/playground/server.mjs
```

Run Caddy with the same environment and the checked-in configuration. The
foreground commands are suitable for a service manager with a restart policy.

```sh
caddy validate --config deploy/Caddyfile --adapter caddyfile
caddy run --config deploy/Caddyfile --adapter caddyfile
```

The default loopback ports are 3000, 4101, 4102, and 4103. To change them, set
`RELAY_PLAYGROUND_PORT`, `RELAY_AIRLINE_PORT`, `RELAY_HOTEL_PORT`, and
`RELAY_TRANSPORT_PORT` consistently for both processes. When using a different
reverse proxy, preserve the incoming public `Host` header, allow the bridge popup
to communicate with its opener, and avoid buffering provider responses. The
lost-response scenario relies on an incomplete response reaching the browser.
Keep Caddy's certificate storage persistent as well.

Public mode requires all four distinct HTTPS origins and an absolute provider
data path. Provider cookies use `Secure`, `HttpOnly`, and a host-only `__Host-`
prefix. State changes still require the owning provider's origin. Public
provider APIs have a shared process-level request limit per provider. If a
deployment expects substantial traffic, configure fair client-level limits at
the ingress. With the public origin variables unset, the local launcher and
existing HTTP test flow work as before.

## Verify a deployed instance

Request `/healthz` over all four HTTPS origins, then check that the Playground's
`/config.json` reports the three public provider origins. In a clean browser,
run the normal trip, hotel-replacement scenario, and lost-response scenario.
Accept the provider popups, follow the receipt links, and check that a receipt
remains readable after restarting the launcher. These steps require an
authorized public deployment.

The repository also exercises this topology locally with a TLS reverse proxy,
four test hostnames, and an ephemeral test certificate.

```sh
pnpm build
RELAY_TEST_HTTPS=1 NSDEPLOY_DIR=/path/to/nsdeploy pnpm test:playground
```

Deterministic planning is the default. Visitors can opt into OpenAI with
their own key. Validate that mode with an authorized key before recording
a live-model demonstration. The public V24 smoke test requires a reachable
deployment.

The provider files under `/public/` expose read-only discovery and
catalogs to other origins. For a public smoke test, check that
`/public/catalog.json` is readable from a separate test origin, while
private receipts and provider writes still require their existing
session and origin checks.

## Vercel

Vercel can serve the built Playground assets. Relay's current launcher also
serves the runtime modules and connection configuration. A split deployment
would need to map those routes to the frontend or proxy them to a backend
and preserve the Playground origin in the provider configuration. The three
provider processes still need durable SQLite and key storage on a separate
host. The checked-in Caddy setup serves all four origins from one host.

## Record the submission demo

Use the deployed URL after the public smoke test passes. Capture the
failed hotel and blocked ride, the replacement awaiting approval, and
the completed workflow with its receipts. A 90-second walkthrough can
use this sequence.

Devpost rules verification remains open. The request from the development
environment received HTTP 403 at the network proxy. This is a submission
item and does not affect the local integration checks.

1. **0–15 seconds.** “The flight is booked, but the hotel failed.
   What should the agent do now? Relay gives the workflow a record
   of what already happened.”
2. **15–40 seconds.** Open the failed trip. Show the original flight
   receipt and the blocked ride. “The hotel provider confirmed that
   the reservation didn’t happen. The ride waits for a verified address.”
3. **40–65 seconds.** Ask for a replacement and open the provider
   confirmation. “Relay keeps the flight and asks me to approve the
   replacement hotel before booking it.”
4. **65–90 seconds.** Show the confirmed hotel, the ride’s updated
   destination, and the final receipts. Identify the planner mode
   used in the recording and say that the reservations are synthetic.
