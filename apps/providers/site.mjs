import { execFileSync } from "node:child_process";
import { mkdir, open, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import {
  actionDefinitions,
  recoveryContract,
  demoScenarios,
  validDemoId,
} from "./schema.mjs";
import { openProviderStore } from "./store.mjs";
import { requireHttpsOrigin } from "../shared/deployment.mjs";

export const NSDEPLOY_REVISION = "58e5f31f1ab279c918cc091f394a479c7703526c";
export const faults = [
  "normal",
  "unavailable",
  "drop",
  "delay",
  "status-unavailable",
  "no-cancel",
  "cancel-drop",
];
const staticFiles = new Map([
  ["/", ["manual.html", "text/html"]],
  ["/manual.mjs", ["manual.mjs", "text/javascript"]],
  ["/style.css", ["style.css", "text/css"]],
  ["/schema.mjs", ["schema.mjs", "text/javascript"]],
  ["/actions.mjs", ["actions.mjs", "text/javascript"]],
]);

export function pinnedRuntime(checkout) {
  if (!checkout)
    throw new Error("Set NSDEPLOY_DIR to the pinned runtime checkout");
  const git = (...args) =>
    execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8" }).trim();
  if (
    git("rev-parse", "HEAD") !== NSDEPLOY_REVISION ||
    git("status", "--porcelain", "--", "nsdeploy/runtime")
  ) {
    throw new Error(
      "Expected the pinned nsDeploy revision with an unchanged runtime tree",
    );
  }
  return resolve(checkout, "nsdeploy");
}

function send(res, status, type, body) {
  res.writeHead(status, { "Content-Type": type + "; charset=utf-8" });
  res.end(body);
}
const json = (res, body, status = 200) =>
  send(res, status, "application/json", JSON.stringify(body));

async function readJson(req) {
  const pieces = [];
  let length = 0;
  for await (const bytes of req) {
    length += bytes.length;
    if (length > 8192) throw new Error("Request too large");
    pieces.push(bytes);
  }
  return JSON.parse(Buffer.concat(pieces).toString("utf8"));
}

function validInput(input, schema) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  return (
    schema.required.every((key) => Object.hasOwn(input, key)) &&
    Object.entries(input).every(([key, value]) => {
      if (!Object.hasOwn(schema.properties, key)) return false;
      const field = schema.properties[key];
      return (
        typeof value === "string" &&
        value.length >= field.minLength &&
        value.length <= field.maxLength
      );
    })
  );
}

function exactOrigin(origin) {
  const url = new URL(origin);
  return url.origin === origin && ["http:", "https:"].includes(url.protocol);
}

export async function prepareProvider(provider, file, trustedKeys) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await (await open(file, "a", 0o600)).close();
  return openProviderStore(file, provider, trustedKeys);
}

export async function serveProvider({
  provider,
  store,
  runtime,
  port = 0,
  callers = [],
  publicOrigin,
}) {
  const advertised =
    publicOrigin === undefined
      ? undefined
      : requireHttpsOrigin(publicOrigin, "Provider public origin");
  if (!callers.every(exactOrigin))
    throw new Error("Expected exact HTTP(S) caller origins");
  const definitions = actionDefinitions(provider.id);
  const callerParams = new URLSearchParams({ provider: provider.id });
  for (const caller of callers) callerParams.append("caller", caller);
  const protectedManifest = {
    brand: provider.name,
    deployment: { mode: "static" },
    llm_router: { mock: true, base_url: "browser://mock" },
    networks: [
      {
        name: provider.id,
        front_man: provider.id,
        hocon: "./provider.network.json",
      },
    ],
    actions: {
      version: 1,
      bridge: "./bridge.html",
      module: "./actions.mjs?" + callerParams,
    },
  };
  const { actions: _actions, ...publicManifest } = protectedManifest;
  void _actions;
  const network = {
    tools: [
      {
        name: provider.id,
        instructions:
          "Describe this synthetic travel provider. Booking is handled by the provider site.",
      },
    ],
  };
  const cookie = (advertised ? "__Host-" : "") + "relay_" + provider.id;
  const cookieAttributes =
    "; Path=/; HttpOnly; SameSite=Lax" + (advertised ? "; Secure" : "");
  const expectedHost = advertised && new URL(advertised).host;
  let quotaStarted = 0;
  let quotaUsed = 0;
  let origin;

  function writeCookie(res, id) {
    res.setHeader("Set-Cookie", cookie + "=" + id + cookieAttributes);
  }

  function currentSession(req, res, create = true) {
    const cookies = (req.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim());
    const id = cookies
      .find((value) => value.startsWith(cookie + "="))
      ?.slice(cookie.length + 1);
    const existing = store.session(id);
    if (existing || !create) return existing;
    const fresh = store.newSession();
    writeCookie(res, fresh);
    return store.session(fresh);
  }

  async function route(req, res) {
    const { pathname, searchParams } = new URL(req.url, origin);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (expectedHost && req.headers.host !== expectedHost)
      return json(res, { error: "invalid_host" }, 421);
    if (req.method === "GET" && pathname === "/healthz")
      return json(res, { status: "ready" });
    // A bounded shared limit also covers visitors who repeatedly discard cookies.
    if (advertised && (req.method === "POST" || pathname === "/api/site")) {
      const now = Date.now();
      if (now - quotaStarted >= 60_000) {
        quotaStarted = now;
        quotaUsed = 0;
      }
      if (quotaUsed >= 300) {
        res.setHeader(
          "Retry-After",
          String(
            Math.max(1, Math.ceil((60_000 - (now - quotaStarted)) / 1000)),
          ),
        );
        return json(res, { error: "rate_limited" }, 429);
      }
      quotaUsed++;
    }
    const frames =
      pathname === "/bridge.html" && callers.length
        ? callers.join(" ")
        : "'none'";
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors " +
        frames,
    );
    if (req.method === "GET") {
      if (
        pathname.endsWith("/agent-manifest.json") ||
        pathname.endsWith("/provider.network.json") ||
        pathname.endsWith("/links.json") ||
        pathname === "/recovery-contract.json"
      ) {
        const caller = req.headers.origin;
        if (callers.includes(caller))
          res.setHeader("Access-Control-Allow-Origin", caller);
        res.setHeader("Vary", "Origin");
        const artifacts = {
          "/agent-manifest.json": protectedManifest,
          "/public/agent-manifest.json": publicManifest,
          "/provider.network.json": network,
          "/public/provider.network.json": network,
          "/links.json": { version: 1, networks: {} },
          "/public/links.json": { version: 1, networks: {} },
          "/recovery-contract.json": recoveryContract,
        };
        if (Object.hasOwn(artifacts, pathname))
          return json(res, artifacts[pathname]);
      }
      if (pathname === "/bridge.html") {
        return send(
          res,
          200,
          "text/html",
          '<!doctype html><html lang="en"><meta charset="utf-8"><title>Provider confirmation</title><body><script type="module" src="/runtime/action-bridge.js"></script></body></html>',
        );
      }
      if (
        /^\/runtime\/[a-zA-Z0-9_./-]+\.m?js$/.test(pathname) &&
        !pathname.includes("..")
      ) {
        const asset = await readFile(resolve(runtime, "." + pathname)).catch(
          () => undefined,
        );
        return asset
          ? send(res, 200, "text/javascript", asset)
          : json(res, { error: "not_found" }, 404);
      }
      if (pathname === "/api/site") {
        const session = currentSession(req, res);
        return json(res, {
          id: provider.id,
          name: provider.name,
          faults,
          fault: session.fault,
          records: store.listRecords(session.id),
        });
      }
      const record = /^\/api\/records\/([a-z0-9-]{36})$/.exec(pathname);
      if (record) {
        const session = currentSession(req, res, false);
        if (!session) return json(res, { error: "not_found" }, 404);
        const demo = searchParams.get("demo");
        const scoped =
          demo && validDemoId(demo)
            ? store.demoSession(session.id, demo)
            : null;
        const found = demo
          ? scoped && store.findRecord(scoped.id, record[1])
          : store.findRecord(session.id, record[1]);
        return found
          ? json(res, found)
          : json(res, { error: "not_found" }, 404);
      }
      const staticFile = staticFiles.get(
        /^\/records\/[a-z0-9-]{36}$/.test(pathname) ? "/" : pathname,
      );
      if (staticFile) {
        const [file, type] = staticFile;
        return send(
          res,
          200,
          type,
          await readFile(new URL(file, import.meta.url)),
        );
      }
    }
    if (
      req.method === "POST" &&
      ["/api/action", "/api/fault", "/api/reset"].includes(pathname)
    ) {
      if (
        req.headers.origin !== origin ||
        req.headers["content-type"] !== "application/json"
      ) {
        return json(res, { error: "origin_or_content_type" }, 403);
      }
      let body;
      try {
        body = await readJson(req);
      } catch {
        return json(res, { error: "invalid_json" }, 400);
      }
      if (!body || typeof body !== "object" || Array.isArray(body))
        return json(res, { error: "invalid_json" }, 400);
      const session = currentSession(req, res);
      if (pathname === "/api/reset") {
        writeCookie(res, store.reset(session.id));
        return json(res, { status: "reset" });
      }
      if (pathname === "/api/fault") {
        if (!faults.includes(body.fault))
          return json(res, { error: "invalid_fault" }, 400);
        store.setFault(session.id, body.fault);
        return json(res, { fault: body.fault });
      }
      const definition = definitions.find(({ name }) => name === body.action);
      if (
        !definition ||
        typeof body.requestId !== "string" ||
        !/^[a-zA-Z0-9:_-]{1,160}$/.test(body.requestId) ||
        !validInput(body.input, definition.inputSchema)
      )
        return json(res, { error: "invalid_action" }, 400);
      const scope = body.demoSession;
      if (
        scope !== undefined &&
        (!validDemoId(scope) ||
          (body.demoScenario !== undefined &&
            !demoScenarios.includes(body.demoScenario)))
      ) {
        return json(res, { error: "invalid_demo_scope" }, 400);
      }
      const active = scope
        ? store.demoSession(session.id, scope, body.demoScenario)
        : session;
      if (!active)
        return json(res, { status: "unknown", requestId: body.requestId });
      const { result, delay, drop } = store.execute(
        active.id,
        body.action,
        body.input,
        body.requestId,
        scope,
      );
      if (drop) {
        const output = JSON.stringify(result);
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(output),
        });
        return res.write(output.slice(0, 1), () => res.destroy());
      }
      if (delay) await new Promise((done) => setTimeout(done, 1250));
      return json(res, result);
    }
    return json(res, { error: "not_found" }, 404);
  }

  const server = createServer((req, res) => {
    route(req, res).catch((error) => {
      console.error("Provider request failed", error.name);
      if (res.headersSent) res.destroy();
      else json(res, { error: "provider_unavailable" }, 500);
    });
  });
  await new Promise((done, fail) =>
    server.listen(port, "127.0.0.1", done).once("error", fail),
  );
  const upstream = "http://127.0.0.1:" + server.address().port;
  origin = advertised ?? upstream;
  return {
    origin,
    upstream,
    close: () =>
      new Promise((done) => {
        server.close();
        server.closeAllConnections();
        server.once("close", done);
      }),
  };
}
