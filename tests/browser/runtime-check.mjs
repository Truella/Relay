import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer as httpServer } from "node:http";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";

const root = fileURLToPath(new URL("../../", import.meta.url));
const pinned = "58e5f31f1ab279c918cc091f394a479c7703526c";
assert.ok(
  process.env.NSDEPLOY_DIR,
  "Set NSDEPLOY_DIR to the pinned nsDeploy checkout",
);
const upstream = resolve(process.env.NSDEPLOY_DIR);
const git = (...args) =>
  execFileSync("git", ["-C", upstream, ...args], { encoding: "utf8" }).trim();
assert.equal(git("rev-parse", "HEAD"), pinned);
assert.equal(git("status", "--porcelain", "--", "nsdeploy/runtime"), "");

const database = new DatabaseSync(":memory:");
database.exec(
  "CREATE TABLE ledger (requestId TEXT PRIMARY KEY, receiptId TEXT NOT NULL, status TEXT NOT NULL)",
);
const records = () =>
  database.prepare("SELECT * FROM ledger ORDER BY rowid").all();
const type = (res, contentType, value) => {
  res.setHeader("Content-Type", contentType);
  res.end(value);
};
const json = (res, value) =>
  type(res, "application/json", JSON.stringify(value));
async function runtime(path, res) {
  if (!/^\/runtime\/[\w./-]+\.m?js$/.test(path) || path.includes(".."))
    return false;
  type(
    res,
    "text/javascript",
    await readFile(resolve(upstream, "nsdeploy", "." + path)),
  );
  return true;
}
const app = await createServer({
  root,
  logLevel: "warn",
  optimizeDeps: { entries: ["tests/browser/runtime.html"] },
  plugins: [
    {
      name: "pinned-nsdeploy-fixture",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const { pathname } = new URL(req.url, "http://127.0.0.1");
          if (pathname === "/agent-manifest.json")
            return json(res, {
              networks: [{ name: "coordinator", hocon: "./network.json" }],
              deployment: { mode: "static" },
              llm_router: { mock: true, base_url: "browser://mock" },
            });
          if (pathname === "/network.json")
            return json(res, {
              tools: [{ name: "coordinator", instructions: "Offer recovery." }],
            });
          runtime(pathname, res).then((served) => {
            if (!served) next();
          }, next);
        });
      },
    },
  ],
  server: { host: "127.0.0.1", port: 0 },
  resolve: {
    alias: Object.fromEntries(
      ["core", "agentic-web"].map((name) => [
        "@relay/" + name,
        resolve(root, "packages", name, "src/index.ts"),
      ]),
    ),
  },
});

let host;
let origin;
async function provider(req, res) {
  const { pathname } = new URL(req.url, origin);
  if (await runtime(pathname, res)) return;
  if (pathname === "/agent-manifest.json") {
    res.setHeader("Access-Control-Allow-Origin", host);
    return json(res, {
      networks: [{ name: "fixture" }],
      actions: {
        version: 1,
        bridge: "./bridge.html",
        module: "./provider.mjs?caller=" + encodeURIComponent(host),
      },
    });
  }
  if (pathname === "/provider.mjs")
    return type(
      res,
      "text/javascript",
      await readFile(new URL("./runtime-provider.mjs", import.meta.url)),
    );
  if (pathname === "/bridge.html")
    return type(
      res,
      "text/html",
      '<script type="module" src="/runtime/action-bridge.js"></script>',
    );
  if (
    pathname === "/operations" &&
    req.method === "POST" &&
    req.headers.origin === origin
  ) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { name, input, requestId } = JSON.parse(Buffer.concat(chunks));
    if (name === "lookup") {
      return json(
        res,
        database
          .prepare("SELECT * FROM ledger WHERE requestId = ?")
          .get(input.requestId) ?? { status: "missing" },
      );
    }
    if (name === "reserve" && input.variant === "unavailable")
      return json(res, { requestId, status: "rejected" });
    const receiptId =
      name === "reserve" ? "synthetic-" + requestId : input.receiptId;
    if (
      name === "cancel" &&
      !database
        .prepare(
          "SELECT 1 FROM ledger WHERE receiptId = ? AND status = 'reserved'",
        )
        .get(receiptId)
    ) {
      return json(res, { requestId, status: "rejected" });
    }
    const status = name === "reserve" ? "reserved" : "cancelled";
    database
      .prepare("INSERT INTO ledger VALUES (?, ?, ?)")
      .run(requestId, receiptId, status);
    if (name === "reserve" && input.variant === "lost") {
      const body = JSON.stringify({ requestId, receiptId, status });
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
      });
      return res.write(body.slice(0, 1), () => res.destroy());
    }
    return json(res, { requestId, receiptId, status });
  }
  res.writeHead(404).end();
}
const site = httpServer((req, res) => {
  provider(req, res).catch((error) => {
    console.error(error);
    res.destroy();
  });
});
let browser;
try {
  await app.listen(0);
  host = "http://127.0.0.1:" + app.httpServer.address().port;
  await new Promise((done, fail) =>
    site.listen(0, "127.0.0.1", done).once("error", fail),
  );
  origin = "http://127.0.0.1:" + site.address().port;
  browser = await chromium.launch(
    process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {},
  );
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  page.setDefaultTimeout(10000);
  await page.goto(
    host + "/tests/browser/runtime.html?provider=" + encodeURIComponent(origin),
  );
  await page.waitForFunction(() => window.integration);
  const confirm = (target, name = "Confirm actions") =>
    target.getByRole("button", { name, exact: true }).click();
  const openProvider = async () => {
    const popupEvent = context.waitForEvent("page");
    await confirm(page, "Open action site");
    const popup = await popupEvent;
    await popup.waitForURL(origin + "/bridge.html");
    return popup;
  };
  const write = async (id, { discover = false, cancel = false } = {}) => {
    const pending = page.evaluate(
      (workflowId) => window.integration.start(workflowId),
      id,
    );
    await confirm(page); // Relay revision approval
    if (discover) await confirm(page); // Cross-origin consent
    await confirm(page); // Runtime action review
    await confirm(await openProvider(), cancel ? "Cancel" : "Confirm actions");
    return pending;
  };
  await page.evaluate(() =>
    window.integration.register("recover", "unavailable"),
  );
  const failed = await write("recover", { discover: true });
  assert.equal(failed.operations[0].state, "failed");
  assert.equal(records().length, 0);
  const replaced = await page.evaluate(() => window.integration.replace());
  assert.equal(replaced.plan.revision, 1);
  const completed = await write("recover");
  const attempt = completed.attempts.at(-1);
  assert.equal(completed.status, "completed");
  assert.equal(records()[0].requestId, attempt.requestId + ":0");
  assert.equal(
    completed.operations[0].receipt.receiptId,
    records()[0].receiptId,
  );
  console.log(
    "PASS runtime V10/V11: the provider rejected the first write, the host reinvoked the coordinator, and the approved replacement persisted",
  );

  const reversing = page.evaluate(() => window.integration.reverse("recover"));
  await confirm(page); // Fresh compensation approval
  await confirm(page); // Runtime action review
  await confirm(await openProvider());
  await confirm(page); // Runtime review for status read
  const reversed = await reversing;
  assert.equal(reversed.operations[0].state, "compensated");
  assert.equal(
    reversed.attempts.at(-1).verificationOutcome.status,
    "succeeded",
  );
  assert.deepEqual(
    records().map(({ status }) => status),
    ["reserved", "cancelled"],
  );
  assert.equal(records()[0].receiptId, records()[1].receiptId);
  console.log(
    "PASS runtime V14: the provider persisted cancellation and the read action verified it",
  );

  await page.evaluate(() =>
    window.integration.register("decline", "alternate"),
  );
  const declined = await write("decline", { cancel: true });
  assert.equal(declined.operations[0].state, "unknown");
  assert.equal(records().length, 2);
  console.log(
    "PASS runtime V13: provider confirmation declined with no write and a conservative unknown receipt",
  );
  await page.evaluate(() => window.integration.register("lost", "lost"));
  const interrupted = await write("lost");
  assert.equal(interrupted.operations[0].state, "unknown");
  const originalId = interrupted.attempts[0].requestId;
  const read = page.evaluate(() => window.integration.verify("lost"));
  await confirm(page);
  const verified = await read;
  assert.equal(verified.operations[0].receipt.requestId, originalId);
  assert.equal(
    records().filter(({ requestId }) => requestId === originalId + ":0").length,
    1,
  );
  assert.equal(records().length, 3);
  console.log(
    "PASS runtime V12: lost response stayed unknown until lookup confirmed the same provider request",
  );
} finally {
  await browser?.close();
  site.closeAllConnections();
  site.close();
  await app.close();
  database.close();
}
