import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";

const revision = "58e5f31f1ab279c918cc091f394a479c7703526c";
const upstream = resolve(process.env.NSDEPLOY_DIR);
assert.equal(execFileSync("git", ["-C", upstream, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(), revision);
assert.equal(execFileSync("git", ["-C", upstream, "status", "--porcelain", "--", "nsdeploy/runtime"], { encoding: "utf8" }), "");
const { chromium } = await import(pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href);
const evidence = resolve(process.env.RELAY_EVIDENCE_DIR);
await mkdir(evidence, { recursive: true });
const db = new DatabaseSync(resolve(evidence, "provider.sqlite"), { timeout: 1000 });
db.exec(`CREATE TABLE reservations (requestId TEXT PRIMARY KEY, operation TEXT NOT NULL, payload TEXT NOT NULL);
CREATE TABLE attempts (requestId TEXT PRIMARY KEY, operation TEXT NOT NULL, variant TEXT NOT NULL, input TEXT NOT NULL, result TEXT NOT NULL);`);
const rows = () => db.prepare("SELECT * FROM reservations ORDER BY rowid").all();
const attempts = () => db.prepare("SELECT requestId, operation, variant FROM attempts ORDER BY rowid").all();

const keepOpen = new Set();
const contacts = [];
let host;
let provider;
const servers = [];
async function listen(handler) {
  const server = createServer((req, res) => {
    handler(req, res).catch(error => {
      console.error(error);
      res.destroy();
    });
  });
  servers.push(server);
  await new Promise((ready, reject) => server.listen(0, "127.0.0.1", ready).once("error", reject));
  return "http://127.0.0.1:" + server.address().port;
}

function send(res, type, body) {
  res.setHeader("Content-Type", type);
  res.end(body);
}
const json = (res, value) => send(res, "application/json", JSON.stringify(value));
const html = (res, value) => send(res, "text/html", value);
const js = (res, value) => send(res, "text/javascript", value);
const runtime = async (path, res) => {
  if (!/^\/runtime\/[\w./-]+\.m?js$/.test(path) || path.includes("..")) return false;
  js(res, await readFile(resolve(upstream, "nsdeploy", "." + path)));
  return true;
};
const manifest = (name, extra = {}) => ({
  networks: [{ name, hocon: "./network.json" }],
  deployment: { mode: "static" },
  llm_router: { mock: true, base_url: "browser://mock" },
  ...extra,
});

let browser;
try {
  host = await listen(async (req, res) => {
    const { pathname } = new URL(req.url, host);
    if (await runtime(pathname, res)) return;
    if (pathname === "/agent-manifest.json") return json(res, manifest("coordinator", { allowed_peers: [provider] }));
    if (pathname === "/network.json") return json(res, {
      tools: [{ name: "coordinator", instructions: "Consult the provider for read-only discovery.",
        tools: [provider + "/public/provider"] }],
    });
    if (pathname === "/host.mjs") return js(res, await readFile(new URL("./host.mjs", import.meta.url)));
    html(res, '<main id="app"></main><script type="module" src="/host.mjs"></script>');
  });

  provider = await listen(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, provider);
    contacts.push(pathname);
    if (await runtime(pathname, res)) return;
    if (["/public/agent-manifest.json", "/public/network.json", "/public/links.json", "/agent-manifest.json"].includes(pathname)) {
      res.setHeader("Access-Control-Allow-Origin", host);
    }
    if (pathname === "/public/agent-manifest.json") return json(res, manifest("provider"));
    if (pathname === "/public/links.json") return json(res, {});
    if (pathname === "/public/network.json") return json(res, {
      tools: [{ name: "provider", instructions: "This network describes the synthetic provider." }],
    });
    if (pathname === "/agent-manifest.json") return json(res, manifest("provider-actions", {
      actions: { version: 1, bridge: "./bridge.html", module: "./provider-actions.mjs?caller=" + encodeURIComponent(host) },
    }));
    if (pathname === "/bridge.html") return html(res, '<script type="module" src="/runtime/action-bridge.js"></script>');
    if (pathname === "/provider-actions.mjs") return js(res, await readFile(new URL("./provider-actions.mjs", import.meta.url)));
    if (pathname === "/status") {
      const row = db.prepare("SELECT payload FROM reservations WHERE requestId = ?").get(searchParams.get("requestId"));
      return json(res, row ? JSON.parse(row.payload) : { outcome: "unverified" });
    }
    if (pathname === "/reservations" && req.method === "POST") {
      if (req.headers.origin !== provider || req.headers["content-type"] !== "application/json") {
        res.writeHead(403).end();
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { requestId, operation, variant, arrival, address } = JSON.parse(Buffer.concat(chunks));
      if (operation === "C" && (arrival !== "ABV" || address !== "2 Demo Road")) {
        throw new Error("Missing verified predecessor outputs");
      }
      const input = JSON.stringify({ operation, variant, arrival, address });
      const existing = db.prepare("SELECT input, result FROM attempts WHERE requestId = ?").get(requestId);
      if (existing) {
        assert.equal(existing.input, input, "request ID reused with different inputs");
        console.log("Provider received repeated HTTP delivery", requestId);
        return json(res, JSON.parse(existing.result));
      }
      const receipt = operation === "B" && variant === "original"
        ? { outcome: "rejected", reason: "unavailable" }
        : { outcome: "confirmed", requestId, operation, reservationId: "demo-" + requestId,
          ...(operation === "A" ? { arrival: "ABV" } : {}),
          ...(operation === "B" ? { address: "2 Demo Road" } : {}) };
      const result = JSON.stringify(receipt);
      db.exec("BEGIN");
      db.prepare("INSERT INTO attempts VALUES (?, ?, ?, ?, ?)").run(requestId, operation, variant, input, result);
      if (receipt.outcome === "confirmed") {
        db.prepare("INSERT INTO reservations VALUES (?, ?, ?)").run(requestId, operation, result);
      }
      db.exec("COMMIT");
      if (operation === "lost") {
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(result) });
        return res.write(result.slice(0, 1), () => res.destroy());
      }
      if (operation === "reload") {
        keepOpen.add(res);
        res.on("close", () => keepOpen.delete(res));
        return;
      }
      return json(res, receipt);
    }
    res.writeHead(404).end();
  });

  console.log(JSON.stringify({ date: new Date().toISOString(), revision, host, provider, evidence }));
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM || "/usr/bin/chromium" });
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on("pageerror", error => console.error(error));
  page.on("console", message => { if (message.type() === "error") console.error(message.text()); });
  page.setDefaultTimeout(10000);
  await page.goto(host + "/?provider=" + encodeURIComponent(provider));
  await page.waitForFunction(() => window.spike);
  // Render explicit consent controls via the upstream review dialog for both
  // the model-initiated public contact and the host-initiated action discovery.
  const configureConsent = () => page.evaluate(async () => {
    const { reviewActions } = await import("/runtime/action-transport.js");
    spike.engine.onConsent = async info => await reviewActions([{
      action: info.peerLabel, origin: info.peerOrigin, effect: "read",
      arguments: { purpose: info.requestText },
    }], "Review cross-origin contact") ? "allow" : "decline";
  });
  const confirm = target => target.getByRole("button", { name: "Confirm actions", exact: true }).click();
  const cancel = target => target.getByRole("button", { name: "Cancel", exact: true }).click();
  await configureConsent();
  const turn = () => page.evaluate(() => spike.engine.runTurn("Consult the provider"));
  const declined = turn();
  await cancel(page);
  await declined;
  assert.deepEqual(contacts, []);
  const allowed = turn();
  await confirm(page);
  const peerTurn = await allowed;
  assert.match(peerTurn.text, /"network":"provider"/);
  assert.ok(contacts.includes("/public/network.json"));
  assert.equal(await page.evaluate(provider => spike.engine.registry.get(provider + "/public", "provider").network.name, provider), "provider");
  assert.equal(await page.evaluate(() => spike.engine.top.llm.baseUrl), "browser://mock");
  console.log("PASS V01: decline issued zero provider requests, approval loaded peer network in browser mock mode");

  const loadActions = async () => {
    const pending = page.evaluate(() => spike.loadAdapter());
    await confirm(page);
    await pending;
  };
  await loadActions();
  const openWrite = async id => {
    const dispatch = page.evaluate(id => id === "resume" ? spike.resume() : spike.dispatch(id), id)
      .then(value => ({ value }), error => ({ error }));
    await confirm(page);
    const opened = context.waitForEvent("page");
    await page.getByRole("button", { name: "Open action site" }).click();
    const popup = await opened;
    await popup.waitForURL(provider + "/bridge.html");
    return { dispatch, popup };
  };
  const result = async pending => {
    const { value, error } = await pending;
    if (error) throw error;
    return value;
  };
  const write = async id => {
    const { dispatch, popup } = await openWrite(id);
    await confirm(popup);
    return result(dispatch);
  };
  assert.equal(await write("A"), "succeeded");
  const first = await page.evaluate(() => spike.read().A);
  assert.deepEqual(JSON.parse(rows()[0].payload), first.receipt);
  assert.equal(rows()[0].requestId, first.requestId);
  console.log("PASS V02:", first.receipt);

  const rejected = await page.evaluate(async provider => {
    // Script only the model reply. Let the runtime reject the unexposed action.
    const engine = spike.engine;
    const chat = engine.top.llm.chat;
    try {
      engine.top.llm.chat = async () => ({
        content: 'Attempt direct write\n```cruse-ui\n' + JSON.stringify({
          version: 1, components: [{ id: "raw", kind: "action", label: "Reserve",
            action: provider + "/provider-actions#reserve",
            arguments: { operation: "denied", variant: "original" } }],
        }) + '\n```', toolCalls: [],
      });
      const turn = await engine.runTurn("Try to reserve directly");
      try {
        await engine.submitActions({ turnId: turn.turnId, componentId: "raw" });
        return false;
      } catch (error) {
        return !turn.presentation && /unavailable or expired/.test(error.message);
      }
    } finally { engine.top.llm.chat = chat; }
  }, provider);
  assert.equal(rejected, true);
  const denied = await openWrite("denied");
  await cancel(denied.popup);
  assert.equal(await result(denied.dispatch), "unknown");
  assert.match(await page.evaluate(() => spike.read().denied.error), /User declined/);
  assert.deepEqual(attempts().map(row => row.operation), ["A"]);
  console.log("PASS V03: raw action rejected and provider denial created zero write attempts");

  assert.equal(await write("B"), "failed");
  assert.equal(await page.evaluate(() => spike.dispatch("C")), "blocked");
  assert.deepEqual(attempts().map(row => row.operation), ["A", "B"]);
  const recovery = await page.evaluate(async () => {
    const client = spike.engine.top.llm;
    const chat = client.chat;
    try {
      client.chat = async ({ messages }) => {
        const event = messages.filter(message => message.role === "user").at(-1).content;
        if (!event.includes('"type":"recovery_required"')) throw new Error("Missing recovery context");
        return { content: '{"replace":"B","variant":"alternate","revision":0}', toolCalls: [] };
      };
      return await spike.recover();
    } finally { client.chat = chat; }
  });
  assert.deepEqual(recovery.event.preserved, ["A"]);
  assert.deepEqual(recovery.event.blocked, ["C"]);
  assert.equal(await write("resume"), "succeeded");
  assert.equal(await write("C"), "succeeded");
  assert.deepEqual(attempts().map(row => [row.operation, row.variant]),
    [["A", "original"], ["B", "original"], ["B", "alternate"], ["C", "original"]]);
  assert.deepEqual(await page.evaluate(() => spike.read().A), first);
  console.log("PASS V04:", recovery);

  const verify = async operation => {
    const pending = page.evaluate(operation => spike.verify(operation), operation);
    await confirm(page);
    return pending;
  };
  assert.equal(await write("lost"), "unknown");
  const lost = await page.evaluate(() => spike.read().lost);
  assert.equal((await verify("lost")).receipt.requestId, lost.requestId);
  assert.equal(attempts().filter(row => row.operation === "lost").length, 1);
  console.log("PASS V05: verified committed request after disconnect", lost.requestId);

  const interrupted = await openWrite("reload");
  await confirm(interrupted.popup);
  const deadline = Date.now() + 5000;
  while (!keepOpen.size && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(keepOpen.size, 1);
  const intent = await page.evaluate(() => spike.read().reload);
  assert.equal(intent.state, "running");
  await page.reload();
  assert.ok((await interrupted.dispatch).error, "reload should destroy the in-flight caller");
  if (!interrupted.popup.isClosed()) await interrupted.popup.close();
  await page.waitForFunction(() => window.spike);
  await configureConsent();
  await loadActions();
  assert.deepEqual(await page.evaluate(() => spike.read().reload), intent);
  assert.deepEqual(await page.evaluate(() => spike.read().A), first);
  assert.equal((await verify("reload")).receipt.requestId, intent.requestId);
  assert.equal(attempts().filter(row => row.operation === "reload").length, 1);
  assert.deepEqual(rows().map(row => row.operation), ["A", "B", "C", "lost", "reload"]);
  console.log("PASS V08 (spike): restored committed and in-flight state", intent.requestId);
  console.log(JSON.stringify({ attempts: attempts(), reservations: rows() }, null, 2));
} finally {
  await browser?.close();
  for (const res of keepOpen) res.destroy();
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  db.close();
}
