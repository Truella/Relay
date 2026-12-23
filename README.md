# Relay

**Flight booked. Hotel failed. Now what?**

Relay keeps the confirmed flight, asks for approval to book a replacement hotel, and holds the ride until the new address is verified. The travel Playground demonstrates this with synthetic reservations across independent provider websites.

![The Relay Playground before, during, and after hotel recovery](docs/media/relay-hotel-recovery.gif)

Relay is an open-source TypeScript SDK for executing and recovering dependent workflows across websites.

- [Run the Playground or install the SDK from tarballs](docs/09-PHASE-5.md)
- [Read the SDK architecture and data model](docs/02-TECHNICAL-PRD.md)
- [Review the acceptance criteria](docs/04-VALIDATION-AND-ACCEPTANCE.md)
- [See the Phase 6 validation results](docs/10-PHASE-6.md)
- [Configure a public HTTPS deployment](docs/11-HTTPS-DEPLOYMENT.md)

The default demo uses deterministic planning and runs without model credentials. You can also supply an OpenAI key for live planning and recovery through the pinned nsDeploy runtime. Provider approvals and action calls use nsDeploy in either mode. Each provider records its own synthetic reservations in SQLite.

Relay is distributed under the [MIT License](LICENSE). The separately fetched [nsDeploy runtime](https://github.com/cognizant-ai-lab/nsdeploy/blob/58e5f31f1ab279c918cc091f394a479c7703526c/LICENSE.txt) uses Apache 2.0.
