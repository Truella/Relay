import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import airline from "../airline/provider.mjs";
import hotel from "../hotel/provider.mjs";
import transport from "../transport/provider.mjs";
import {
  pinnedRuntime,
  prepareProvider,
  serveProvider,
} from "../providers/site.mjs";

import {
  playgroundSettings,
  validatePublicOrigins,
} from "../shared/deployment.mjs";

import { coordinatorNetwork, publicInventory } from "../shared/network.mjs";

const dist = fileURLToPath(new URL("./dist/", import.meta.url));
const providers = [airline, hotel, transport];
const json = (res, value) => {
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(value));
};

export async function startPlayground({
  checkout,
  directory,
  port = 3000,
  providerPorts = [4101, 4102, 4103],
  publicOrigins,
}) {
  const advertised = publicOrigins && validatePublicOrigins(publicOrigins);
  const expectedHost = advertised && new URL(advertised.playground).host;
  const runtime = pinnedRuntime(checkout);
  await stat(resolve(dist, "index.html"));
  const stores = [];
  const sites = [];
  const upstreams = {};
  let ready = false;
  const origins = {};
  const coordinatorManifest = {
    networks: [
      {
        name: "coordinator",
        front_man: "coordinator",
        hocon: "./network.json",
      },
    ],
    deployment: { mode: "static" },
    llm_router: {
      mock: true,
      base_url: "browser://mock",
      byok_router: "https://api.openai.com/v1",
    },
  };
  const server = createServer((req, res) => {
    serve(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(404);
      res.end();
    });
  });
  async function serve(req, res) {
    const { pathname } = new URL(req.url, "http://127.0.0.1");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (expectedHost && req.headers.host !== expectedHost) {
      res.writeHead(421).end();
      return;
    }
    if (req.method !== "GET") {
      res.writeHead(405).end();
      return;
    }
    if (pathname === "/healthz" || pathname === "/config.json") {
      res.setHeader("Cache-Control", "no-store");
      if (!ready) {
        res.statusCode = 503;
        return json(res, { status: "starting" });
      }
      if (pathname === "/healthz") return json(res, { status: "ready" });
      return json(res, origins);
    }
    if (pathname === "/agent-manifest.json")
      return json(res, coordinatorManifest);
    if (pathname === "/network.json") return json(res, coordinatorNetwork());
    if (pathname === "/catalog.json")
      return json(
        res,
        Object.fromEntries(
          providers.map((provider) => [provider.id, publicInventory(provider)]),
        ),
      );
    if (pathname === "/links.json")
      return json(res, { version: 1, networks: {} });
    let file;
    let type;
    if (
      /^\/runtime\/[\w./-]+\.m?js$/.test(pathname) &&
      !pathname.includes("..")
    ) {
      file = resolve(runtime, "." + pathname);
      type = "text/javascript";
    } else if (/^\/assets\/[\w.-]+\.(js|css)$/.test(pathname)) {
      file = resolve(dist, "." + pathname);
      type = pathname.endsWith(".css") ? "text/css" : "text/javascript";
    } else if (pathname === "/guide") {
      file = new URL("./guide.html", import.meta.url);
      type = "text/html";
    } else if (pathname === "/") {
      file = resolve(dist, "index.html");
      type = "text/html";
    } else {
      res.writeHead(404).end();
      return;
    }
    const content = await readFile(file);
    res.setHeader("Content-Type", type + "; charset=utf-8");
    res.end(content);
  }
  async function close() {
    await Promise.all(sites.map((site) => site.close()));
    for (const store of stores) store.close();
    await new Promise((done) => {
      server.close(done);
      server.closeAllConnections();
    });
  }
  try {
    await new Promise((done, fail) =>
      server.listen(port, "127.0.0.1", done).once("error", fail),
    );
    upstreams.playground = "http://127.0.0.1:" + server.address().port;
    const origin = advertised?.playground ?? upstreams.playground;
    const keys = {};
    for (const [index, provider] of providers.entries()) {
      const store = await prepareProvider(
        provider,
        resolve(directory, provider.id + ".sqlite"),
        keys,
      );
      stores.push(store);
      keys[provider.id] = store.publicKey;
      const site = await serveProvider({
        provider,
        store,
        runtime,
        port: providerPorts[index],
        callers: [origin],
        publicOrigin: advertised?.[provider.id],
      });
      sites.push(site);
      origins[provider.id] = site.origin;
      upstreams[provider.id] = site.upstream;
    }
    ready = true;
    return { origin, origins, upstreams, close };
  } catch (error) {
    await close();
    throw error;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const app = await startPlayground(playgroundSettings(process.env));
  console.log("Relay Playground " + app.origin);
  for (const [name, origin] of Object.entries(app.origins))
    console.log(name + " " + origin);
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => {
      void app.close();
    });
}
