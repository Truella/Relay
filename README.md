# Relay

Relay is a TypeScript SDK for executing and recovering dependent workflows across independent websites. The travel Playground demonstrates approvals, interruption recovery, and provider receipts using synthetic reservations.

- [Run the Playground or install the SDK from tarballs](docs/09-PHASE-5.md)
- [Read the SDK architecture and data model](docs/02-TECHNICAL-PRD.md)
- [Review the acceptance criteria](docs/04-VALIDATION-AND-ACCEPTANCE.md)
- [See the Phase 6 validation results](docs/10-PHASE-6.md)
- [Configure a public HTTPS deployment](docs/11-HTTPS-DEPLOYMENT.md)

The local Playground uses a deterministic coordinator through the pinned nsDeploy runtime. Each provider records its own synthetic reservations in SQLite. The demo requires no account, payment, or model credentials.

Relay is distributed under the [MIT License](LICENSE). The separately fetched [nsDeploy runtime](https://github.com/cognizant-ai-lab/nsdeploy/blob/58e5f31f1ab279c918cc091f394a479c7703526c/LICENSE.txt) uses Apache 2.0.
