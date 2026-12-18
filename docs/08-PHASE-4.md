# Phase 4 independent providers

Relay Air, Relay Lodgings, and Relay Rides run on three separate origins.
Each owns a SQLite database with independent demo sessions, inventory,
reservations, and a request ledger. All data is synthetic.

## Run locally

Use Node.js 24 and an nsDeploy checkout at commit
`58e5f31f1ab279c918cc091f394a479c7703526c`.

```sh
pnpm install --frozen-lockfile
NSDEPLOY_DIR=/path/to/nsdeploy pnpm dev:providers
```

The launcher prints the airline, hotel, and transport origins on loopback
ports 4101, 4102, and 4103. Port overrides are `RELAY_AIRLINE_PORT`,
`RELAY_HOTEL_PORT`, and `RELAY_TRANSPORT_PORT`. Set `RELAY_PROVIDER_DATA`
to keep SQLite files in a specific persistent directory. The default ignored
directory is `.relay-provider-data`. Keep the directory private because the
airline and hotel databases include their synthetic proof-signing keys.

Each site provides inventory search, a confirmation form, reservation and
request lookup, cancellation, and session-scoped fault controls. A reset
replaces and retires the current session. It preserves other sessions and
their bookings. The primary hotel costs ₦120,000 and the alternate costs
₦135,000. The baseline flight costs ₦180,000 and the transfer costs ₦25,000.
API costs are integer kobo.

## Runtime integration

Set `RELAY_CALLER_ORIGINS` to a comma-separated list of exact origins allowed
to discover actions. The host must obtain consent before contact.

- Publish the read-only network as `<origin>/public/<provider>`, where
  `<provider>` is `airline`, `hotel`, or `transport`. The manifest under
  `/public/` omits the protected action catalog.
- Use the root manifest for the Relay-owned registry. It advertises
  `search_inventory`, `reserve`, `get_status`, and `cancel`, and exposes
  the Relay recovery contract at `/recovery-contract.json`. The nsDeploy
  bridge uses a top-level provider window so actions share the same first-party
  session as the manual UI. Writes require provider confirmation.
- HTTP business calls require the provider's own origin and use an HttpOnly,
  SameSite session cookie. Only configured caller origins receive CORS
  access to public agent artifacts. The SDK uses the bridge, and stores
  no database credentials.
- Ride reservations require the arrival airport, arrival time, hotel address,
  and matching signed proofs from the flight and hotel receipts. Transport
  verifies the claims against pinned provider public keys without reading
  either upstream database. The proofs attest to the synthetic booking at
  issuance and expire after 24 hours. They do not carry live cancellation status.

The provider shell uses shared Node HTTP and semantic HTML with local SQLite.
This is a Phase 4 implementation choice that keeps the local services
dependency-free. Next.js and hosted persistence remain options for future
hosting. The current launcher binds to loopback and supplies three origins
from one process. Public HTTPS hosting, public request limits, and a Playground
are outside this local deliverable.

## Acceptance

```sh
pnpm exec playwright install chromium
NSDEPLOY_DIR=/path/to/nsdeploy pnpm test:providers
```

Set `CHROMIUM` to use an existing Chromium executable. The suite runs the
pinned runtime in Chromium with fixture workflows, provider-side confirmation,
and real SQLite writes. Each run prints its isolated evidence directory.
`RELAY_TEST_DATA` can point to a different parent directory.

| Gate | Evidence                                                                                                                                                                                                                |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V16  | Three origins booked and compensated through the official runtime. Manual and agent operations shared records. A receipt remained accessible after a provider restart. The ride received the airline and hotel outputs. |
| V17  | Duplicate requests returned the same receipt. A changed payload conflicted, concurrent writes respected capacity, and a forced ledger failure rolled back both the inventory update and the reservation.                |
| V18  | Lookup, fault toggles, and reset were isolated by session. After a dropped response, a status read confirmed the original request without another write.                                                                |
