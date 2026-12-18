import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";

const root = fileURLToPath(new URL("../../", import.meta.url));
const server = await createServer({
  root,
  logLevel: "warn",
  optimizeDeps: { entries: ["tests/browser/index.html"] },
  server: { host: "127.0.0.1", port: 0 },
  resolve: {
    alias: {
      "@relay/core": fileURLToPath(
        new URL("../../packages/core/src/index.ts", import.meta.url),
      ),
    },
  },
});

let browser;
try {
  await server.listen(0);
  const address = server.httpServer.address();
  const fixtureUrl = `http://127.0.0.1:${address.port}/tests/browser/index.html`;
  browser = await chromium.launch(
    process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {},
  );
  const context = await browser.newContext();
  const first = await context.newPage();
  const second = await context.newPage();
  await Promise.all([
    first.goto(fixtureUrl + "?interrupt"),
    second.goto(fixtureUrl),
  ]);
  await Promise.all([
    first.waitForFunction(() => window.fixture),
    second.waitForFunction(() => window.fixture),
  ]);
  await first.evaluate(() => window.fixture.register());
  await first.evaluate(() => {
    void window.fixture.start();
  });
  await first.waitForFunction(() => window.fixture.readyToInterrupt());
  const before = await first.evaluate(() => window.fixture.snapshot());
  const firstReceipt = before.operations.find(
    ({ operation }) => operation.id === "A",
  ).receipt;
  const original = before.attempts.find(
    ({ operationId }) => operationId === "B",
  ).requestId;
  await assert.rejects(
    second.evaluate(() => window.fixture.resume()),
    /Another executor is active/,
  );
  assert.deepEqual(
    (await second.evaluate(() => window.fixture.ledger())).map(
      ({ operationId }) => operationId,
    ),
    ["A", "B"],
  );
  console.log(
    "PASS V09: a second tab could read the journal but could not execute the locked workflow",
  );

  await first.reload();
  await first.waitForFunction(() => window.fixture);
  const restored = await first.evaluate(() => window.fixture.resume());
  assert.deepEqual(
    restored.operations.map(({ state }) => state),
    ["blocked", "succeeded", "unknown"],
  );
  assert.equal(
    restored.attempts.find(({ operationId }) => operationId === "B").requestId,
    original,
  );
  assert.deepEqual(
    restored.operations.find(({ operation }) => operation.id === "A").receipt,
    firstReceipt,
  );
  const verified = await first.evaluate(() => window.fixture.reconcile());
  assert.equal(
    verified.operations.find(({ operation }) => operation.id === "B").receipt
      .requestId,
    original,
  );
  const complete = await first.evaluate(() => window.fixture.resume());
  assert.equal(complete.status, "completed");
  assert.deepEqual(
    (await first.evaluate(() => window.fixture.ledger())).map(
      ({ operationId }) => operationId,
    ),
    ["A", "B", "C"],
  );

  await first.close();
  await second.close();
  const reopened = await context.newPage();
  await reopened.goto(fixtureUrl);
  await reopened.waitForFunction(() => window.fixture);
  assert.deepEqual(
    await reopened.evaluate(() => window.fixture.resume()),
    complete,
  );
  assert.equal(
    (await reopened.evaluate(() => window.fixture.ledger())).length,
    3,
  );
  console.log(
    "PASS V08: reload reconciled B by its original request ID and closing/reopening preserved all receipts",
  );
  const events = await reopened.evaluate(() => window.fixture.events());
  assert.deepEqual(
    events.map(({ sequence }, index) => sequence - index),
    events.map(() => 1),
  );
  const rollback = await reopened.evaluate(() =>
    window.fixture.checkAtomicRollback(),
  );
  assert.equal(rollback.name, "BulkError");
  assert.deepEqual(rollback.failures, ["ConstraintError"]);
  assert.equal(rollback.events, rollback.expected);
  assert.equal(rollback.sequence, rollback.expected);
  console.log(
    "PASS V09: a failed IndexedDB transaction rolled back both event append and snapshot update",
  );
  const migrated = await reopened.evaluate(() =>
    window.fixture.checkMigration(),
  );
  assert.deepEqual(migrated.snapshot, complete);
  assert.deepEqual(migrated.events, events);
  console.log(
    "PASS migration: version 1 journal contents survived the version 2 index upgrade",
  );
} finally {
  await browser?.close();
  await server.close();
}
