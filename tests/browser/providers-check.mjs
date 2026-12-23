import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright";
import { createServer } from "vite";
import airline from "../../apps/airline/provider.mjs";
import hotel from "../../apps/hotel/provider.mjs";
import transport from "../../apps/transport/provider.mjs";
import {
  pinnedRuntime,
  prepareProvider,
  serveProvider,
} from "../../apps/providers/site.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const runtime = pinnedRuntime(process.env.NSDEPLOY_DIR);
const parent = resolve(process.env.RELAY_TEST_DATA ?? ".relay-provider-data");
await mkdir(parent, { recursive: true });
const data = await mkdtemp(resolve(parent, "phase-4-"));
const app = await createServer({
  root,
  logLevel: "warn",
  server: { host: "127.0.0.1", port: 0 },
  optimizeDeps: { entries: ["tests/browser/providers.html"] },
  resolve: {
    alias: Object.fromEntries(
      ["core", "agentic-web"].map((name) => [
        "@relay/" + name,
        resolve(root, "packages", name, "src/index.ts"),
      ]),
    ),
  },
  plugins: [
    {
      name: "provider-test-runtime",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const path = new URL(req.url, "http://127.0.0.1").pathname;
          if (path === "/test-external-agent") {
            res.setHeader("Content-Type", "text/html");
            res.end("<title>External agent</title>");
            return;
          }
          if (!/^\/runtime\/[\w./-]+\.m?js$/.test(path) || path.includes(".."))
            return next();
          readFile(resolve(runtime, "." + path)).then((source) => {
            res.setHeader("Content-Type", "text/javascript");
            res.end(source);
          }, next);
        });
      },
    },
  ],
});
const stores = new Map();
const sites = new Map();
const definitions = [airline, hotel, transport];
const keys = {};
const file = (provider) => resolve(data, provider + ".sqlite");
const rows = (provider, query) => {
  const db = new DatabaseSync(file(provider), { readOnly: true });
  try {
    return db
      .prepare(query)
      .all()
      .map((row) => ({ ...row }));
  } finally {
    db.close();
  }
};
let browser;
try {
  await app.listen(0);
  const host = "http://127.0.0.1:" + app.httpServer.address().port;
  for (const provider of definitions) {
    const store = await prepareProvider(provider, file(provider.id), keys);
    stores.set(provider.id, store);
    keys[provider.id] = store.publicKey;
    sites.set(
      provider.id,
      await serveProvider({ provider, store, runtime, callers: [host] }),
    );
  }
  const origins = Object.fromEntries(
    [...sites].map(([id, site]) => [id, site.origin]),
  );
  assert.equal(new Set(Object.values(origins)).size, 3);
  console.log("Provider evidence directory", data);
  browser = await chromium.launch(
    process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {},
  );
  const context = await browser.newContext();
  context.setDefaultTimeout(10000);
  const workflow = await context.newPage();
  workflow.on("pageerror", (error) => console.error(error));
  workflow.setDefaultTimeout(10000);
  const outside = await context.newPage();
  await outside.goto(
    host.replace("127.0.0.1", "localhost") + "/test-external-agent",
  );
  for (const [id, origin] of Object.entries(origins)) {
    const page = await context.newPage();
    await page.goto(origin);
    await page.getByText("No reservations in this session.").waitFor();
    await page.close();
    const manifest = await fetch(origin + "/public/agent-manifest.json", {
      headers: { Origin: host },
    });
    assert.equal(manifest.headers.get("access-control-allow-origin"), "*");
    const published = await manifest.json();
    assert.equal(published.networks[0].name, id);
    assert.equal(published.actions, undefined);
    const unlistedManifest = await fetch(
      origin + "/public/agent-manifest.json",
      { headers: { Origin: "https://unlisted.example" } },
    );
    assert.equal(
      unlistedManifest.headers.get("access-control-allow-origin"),
      "*",
    );
    const arbitrary = { headers: { Origin: "https://unlisted.example" } };
    const catalog = await fetch(origin + "/public/catalog.json", arbitrary);
    assert.equal(catalog.headers.get("access-control-allow-origin"), "*");
    for (const item of await catalog.json()) {
      assert.equal(typeof item.id, "string");
      assert.equal(item.remaining, undefined);
    }
    const net = await (
      await fetch(origin + "/public/provider.network.json", arbitrary)
    ).json();
    assert.equal(
      net.tools.filter(({ instructions }) => instructions).length,
      2,
    );
    assert.ok(
      net.tools.every(
        ({ function: spec }) =>
          spec.description && spec.parameters.type === "object",
      ),
    );
    const runtimeDiscovery = await outside.evaluate(async (providerOrigin) => {
      const { AgentNetwork, validateNetwork } =
        await import("/runtime/kernel.js");
      const manifest = await fetch(
        providerOrigin + "/public/agent-manifest.json",
      );
      const [spec] = (await manifest.json()).networks;
      const source = await fetch(new URL(spec.hocon, manifest.url));
      const network = new AgentNetwork(await source.json(), spec.name);
      const published = await fetch(providerOrigin + "/public/catalog.json");
      return {
        errors: validateNetwork(network).errors,
        front: network.findFrontMan(),
        inventoryTool: network.classifyTool("published_inventory").kind,
        entries: (await published.json()).length,
      };
    }, origin);
    assert.deepEqual(runtimeDiscovery.errors, []);
    assert.equal(runtimeDiscovery.front, id);
    assert.equal(runtimeDiscovery.inventoryTool, "toolbox");
    assert.ok(runtimeDiscovery.entries > 0);
    const protectedFromOutside = await fetch(
      origin + "/agent-manifest.json",
      arbitrary,
    );
    assert.equal(
      protectedFromOutside.headers.get("access-control-allow-origin"),
      null,
    );
    await protectedFromOutside.body.cancel();
    await unlistedManifest.body.cancel();
    const bridge = await fetch(origin + "/bridge.html");
    assert.match(
      bridge.headers.get("content-security-policy"),
      /(?:^|; )frame-ancestors /,
    );
    assert.equal(
      bridge.headers.get("content-security-policy").split("; ").at(-1),
      "frame-ancestors " + host,
    );
    await bridge.body.cancel();
    const protectedManifest = await (
      await fetch(origin + "/agent-manifest.json")
    ).json();
    assert.equal(protectedManifest.actions.version, 1);
    const forbidden = await fetch(origin + "/api/action", {
      method: "POST",
      headers: { Origin: host, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.headers.get("access-control-allow-origin"), null);
  }
  await outside.close();

  await workflow.goto(
    host + "/tests/browser/providers.html?" + new URLSearchParams(origins),
  );
  const confirm = (target, name = "Confirm actions") =>
    target.getByRole("button", { name, exact: true }).click();
  for (const origin of Object.values(origins)) {
    await workflow.getByText(origin, { exact: false }).waitFor();
    await confirm(workflow); // Consent before the host fetches the recovery contract
  }
  await workflow.waitForFunction(() => window.providerTest);
  const popup = async (origin) => {
    const opened = context.waitForEvent("page");
    await confirm(workflow, "Open action site");
    const page = await opened;
    await page.waitForURL(origin + "/bridge.html");
    return page;
  };
  const trip = workflow.evaluate(() => window.providerTest.run());
  void trip.catch(() => {});
  for (const origin of Object.values(origins)) {
    await confirm(workflow); // Relay approval
    await confirm(workflow); // Runtime action approval
    await confirm(await popup(origin)); // Provider-side approval
  }
  const complete = await trip;
  assert.equal(complete.status, "completed");
  assert.equal(
    complete.operations[2].output.hotelAddress,
    "10 Demo Garden Road, Abuja",
  );
  assert.equal(complete.operations[2].output.arrivalAirport, "ABV");
  for (const [index, [id, origin]] of Object.entries(origins).entries()) {
    const stored = rows(id, "SELECT payload, status FROM reservations");
    assert.equal(stored.length, 1);
    assert.equal(stored[0].status, "reserved");
    const receipt = complete.operations[index].receipt;
    assert.equal(JSON.parse(stored[0].payload).receiptId, receipt.receiptId);
    const page = await context.newPage();
    await page.goto(origin + receipt.evidence.recordPath);
    await page.getByText(receipt.receiptId, { exact: true }).waitFor();
    await page.getByText("reserved", { exact: true }).waitFor();
    await page.close();
  }

  const reversing = workflow.evaluate(() => window.providerTest.reverse());
  void reversing.catch(() => {});
  for (const origin of [origins.transport, origins.airline, origins.hotel]) {
    await confirm(workflow); // Separate scoped cancellation approval
    await confirm(workflow); // Runtime review
    await confirm(await popup(origin)); // Provider approval
    await confirm(workflow); // Review status lookup
    await popup(origin); // First-party session for read
  }
  const reversed = await reversing;
  assert.equal(reversed.status, "cancelled");
  for (const id of Object.keys(origins)) {
    assert.deepEqual(rows(id, "SELECT status FROM reservations"), [
      { status: "cancelled" },
    ]);
  }
  const manual = await context.newPage();
  await manual.goto(origins.hotel);
  await manual.getByLabel("Inventory item").selectOption("terrace");
  manual.once("dialog", (dialog) => dialog.accept());
  await manual.getByRole("button", { name: "Review reservation" }).click();
  await manual.waitForURL(/\/records\//);
  await manual.getByText("reserved", { exact: true }).waitFor();
  const manualRecordUrl = manual.url();
  const manualRecordId = new URL(manualRecordUrl).pathname.split("/").at(-1);
  assert.equal(
    rows("hotel", "SELECT status FROM reservations").filter(
      ({ status }) => status === "reserved",
    ).length,
    1,
  );
  const changed = await context.request.get(
    origins.hotel + "/api/records/" + manualRecordId,
  );
  const manualReceipt = await changed.json();
  assert.equal(manualReceipt.itemId, "terrace");
  const manualLookup = workflow.evaluate(
    (id) => window.providerTest.lookupManualHotel(id),
    manualReceipt.requestId,
  );
  void manualLookup.catch(() => {});
  await confirm(workflow);
  await popup(origins.hotel);
  const observed = await manualLookup;
  assert.equal(observed.status, "succeeded");
  assert.equal(observed.receipt.receiptId, manualRecordId);
  assert.equal(observed.output.hotelAddress, "25 Demo Terrace Lane, Abuja");

  const hotelPort = Number(new URL(origins.hotel).port);
  await sites.get("hotel").close();
  stores.get("hotel").close();
  const reopened = await prepareProvider(hotel, file("hotel"));
  stores.set("hotel", reopened);
  sites.set(
    "hotel",
    await serveProvider({
      provider: hotel,
      store: reopened,
      runtime,
      port: hotelPort,
      callers: [host],
    }),
  );
  await manual.reload();
  await manual.getByText(manualRecordId, { exact: true }).waitFor();
  manual.once("dialog", (dialog) => dialog.accept());
  await manual
    .getByRole("button", { name: "Cancel reservation", exact: true })
    .click();
  await manual.getByText("Reservation cancelled.", { exact: true }).waitFor();
  await manual.getByText("cancelled", { exact: true }).waitFor();
  assert.equal(
    rows("hotel", "SELECT status FROM reservations").every(
      ({ status }) => status === "cancelled",
    ),
    true,
  );
  console.log(
    "PASS V16: pinned runtime booked and compensated across three origins, then manual UI read persisted records after a provider restart",
  );

  const testContext = await browser.newContext();
  const otherContext = await browser.newContext();
  const call = async (
    session,
    provider,
    name,
    input,
    requestId = crypto.randomUUID(),
  ) => {
    const response = await session.request.post(
      origins[provider] + "/api/action",
      {
        headers: { Origin: origins[provider] },
        data: { action: name, input, requestId },
      },
    );
    assert.equal(response.status(), 200);
    return response.json();
  };
  const configure = async (session, provider, path, body) => {
    const response = await session.request.post(
      origins[provider] + "/api/" + path,
      {
        headers: { Origin: origins[provider] },
        data: body,
      },
    );
    assert.equal(response.status(), 200);
  };
  for (const session of [testContext, otherContext])
    await session.request.get(origins.airline + "/api/site");
  const faultDb = new DatabaseSync(file("airline"), { timeout: 3000 });
  try {
    faultDb.exec(`CREATE TRIGGER fail_test_ledger BEFORE INSERT ON ledger
      WHEN NEW.request = 'forced-ledger-failure'
      BEGIN SELECT RAISE(ABORT, 'test ledger rejection'); END;`);
    const beforeStock = rows(
      "airline",
      "SELECT session, item, remaining FROM inventory ORDER BY session, item",
    );
    const beforeRecords = rows("airline", "SELECT id FROM reservations");
    const response = await testContext.request.post(
      origins.airline + "/api/action",
      {
        headers: { Origin: origins.airline },
        data: {
          action: "reserve",
          input: { itemId: "AB100" },
          requestId: "forced-ledger-failure",
        },
      },
    );
    assert.equal(response.status(), 500);
    assert.deepEqual(
      rows(
        "airline",
        "SELECT session, item, remaining FROM inventory ORDER BY session, item",
      ),
      beforeStock,
    );
    assert.deepEqual(
      rows("airline", "SELECT id FROM reservations"),
      beforeRecords,
    );
    assert.equal(
      rows(
        "airline",
        "SELECT request FROM ledger WHERE request = 'forced-ledger-failure'",
      ).length,
      0,
    );
  } finally {
    faultDb.exec("DROP TRIGGER IF EXISTS fail_test_ledger");
    faultDb.close();
  }
  const [first, replay] = await Promise.all([
    call(testContext, "airline", "reserve", { itemId: "AB100" }, "same-id"),
    call(testContext, "airline", "reserve", { itemId: "AB100" }, "same-id"),
  ]);
  assert.deepEqual(first, replay);
  assert.equal(first.status, "reserved");
  assert.equal(
    (
      await call(
        testContext,
        "airline",
        "reserve",
        { itemId: "AB200" },
        "same-id",
      )
    ).status,
    "conflict",
  );
  const capacity = await Promise.all([
    call(testContext, "airline", "reserve", { itemId: "AB100" }),
    call(testContext, "airline", "reserve", { itemId: "AB100" }),
  ]);
  assert.deepEqual(capacity.map(({ status }) => status).sort(), [
    "rejected",
    "reserved",
  ]);
  assert.equal(
    rows(
      "airline",
      "SELECT COUNT(*) AS count FROM ledger WHERE request = 'same-id'",
    )[0].count,
    1,
  );
  const unauthenticatedRide = await call(otherContext, "transport", "reserve", {
    itemId: "airport-ride",
    arrivalTime: "2027-01-05T10:00:00+01:00",
    arrivalAirport: "ABV",
    hotelAddress: "Changed Address, Abuja",
    flightProof: complete.operations[0].output.flightProof,
    hotelProof: complete.operations[1].output.hotelProof,
  });
  assert.equal(unauthenticatedRide.reason, "unverified_trip");
  console.log(
    "PASS V17: duplicate delivery used the same receipt, mismatched payload was rejected, inventory stayed within capacity, and a failed ledger insert rolled back the booking",
  );

  assert.equal(
    (
      await call(otherContext, "airline", "get_status", {
        requestId: "same-id",
      })
    ).status,
    "unknown",
  );
  assert.equal(
    (
      await otherContext.request.get(origins.airline + first.recordPath)
    ).status(),
    200,
  ); // UI shell
  assert.equal(
    (
      await otherContext.request.get(
        origins.airline + "/api" + first.recordPath,
      )
    ).status(),
    404,
  );
  await configure(testContext, "airline", "fault", { fault: "unavailable" });
  assert.equal(
    (await call(testContext, "airline", "reserve", { itemId: "AB200" })).reason,
    "unavailable",
  );
  const other = await call(
    otherContext,
    "airline",
    "reserve",
    { itemId: "AB100" },
    "same-id",
  );
  assert.equal(other.status, "reserved");
  assert.notEqual(first.receiptId, other.receiptId);
  await configure(testContext, "airline", "reset", {});
  assert.equal(
    (await call(testContext, "airline", "get_status", { requestId: "same-id" }))
      .status,
    "unknown",
  );
  assert.equal(
    (
      await call(otherContext, "airline", "get_status", {
        requestId: "same-id",
      })
    ).receiptId,
    other.receiptId,
  );
  assert.equal(
    (await call(testContext, "airline", "reserve", { itemId: "AB200" })).status,
    "reserved",
  );

  await configure(testContext, "airline", "fault", { fault: "drop" });
  await assert.rejects(
    call(
      testContext,
      "airline",
      "reserve",
      { itemId: "AB100" },
      "lost-response",
    ),
  );
  const verified = await call(testContext, "airline", "get_status", {
    requestId: "lost-response",
  });
  assert.equal(verified.status, "reserved");
  assert.equal(
    rows(
      "airline",
      "SELECT COUNT(*) AS count FROM ledger WHERE request = 'lost-response'",
    )[0].count,
    1,
  );
  console.log(
    "PASS V18: request lookup, fault settings and reset stayed in the active session, and a lost response was verified without another write",
  );
} finally {
  await browser?.close();
  for (const site of sites.values()) await site.close();
  for (const store of stores.values()) store.close();
  await app.close();
}
