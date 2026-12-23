import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { createServer, request as httpsRequest } from "node:https";
import { resolve } from "node:path";
import { playgroundSettings } from "../../apps/shared/deployment.mjs";

const hosts = {
  playground: "playground.relay-demo.test",
  airline: "air.relay-airline.test",
  hotel: "hotel.relay-hotel.test",
  transport: "ride.relay-transport.test",
};

export async function httpsGateway(directory) {
  const certFile = resolve(directory, "fixture-cert.pem");
  const keyFile = resolve(directory, "fixture-key.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-sha256",
      "-days",
      "1",
      "-subj",
      "/CN=" + hosts.playground,
      "-addext",
      "subjectAltName=" +
        Object.values(hosts)
          .map((host) => "DNS:" + host)
          .join(","),
      "-keyout",
      keyFile,
      "-out",
      certFile,
    ],
    { stdio: "ignore" },
  );
  const [cert, key] = await Promise.all([
    readFile(certFile),
    readFile(keyFile),
  ]);
  const pin = createHash("sha256")
    .update(
      new X509Certificate(cert).publicKey.export({
        format: "der",
        type: "spki",
      }),
    )
    .digest("base64");
  let routes = {};
  const attach = (app) => {
    routes = Object.fromEntries(
      Object.entries(publicOrigins).map(([name, origin]) => [
        new URL(origin).host,
        app.upstreams[name],
      ]),
    );
  };
  const gateway = createServer({ cert, key }, (req, res) => {
    const upstream = routes[req.headers.host];
    if (!upstream) {
      res.writeHead(421).end();
      return;
    }
    const proxy = httpRequest(
      new URL(req.url, upstream),
      {
        method: req.method,
        headers: req.headers,
      },
      (response) => {
        res.writeHead(response.statusCode, response.headers);
        response.on("aborted", () => res.destroy());
        response.on("error", () => res.destroy());
        response.pipe(res);
      },
    );
    proxy.on("error", () => {
      if (!res.headersSent) res.writeHead(502).end();
      else res.destroy();
    });
    res.on("close", () => proxy.destroy());
    req.pipe(proxy);
  });
  await new Promise((done, fail) =>
    gateway.listen(0, "127.0.0.1", done).once("error", fail),
  );
  const port = gateway.address().port;
  const publicOrigins = Object.fromEntries(
    Object.entries(hosts).map(([name, host]) => [
      name,
      "https://" + host + ":" + port,
    ]),
  );

  function request(origin, path, options = {}) {
    const url = new URL(origin);
    return new Promise((resolve, reject) => {
      const req = httpsRequest(
        {
          hostname: "127.0.0.1",
          port,
          path,
          ca: cert,
          servername: url.hostname,
          ...options,
          headers: { Host: url.host, ...options.headers },
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (piece) => {
            body += piece;
          });
          res.on("end", () =>
            resolve({ status: res.statusCode, headers: res.headers, body }),
          );
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      req.end(options.body);
    });
  }

  return {
    publicOrigins,
    attach,
    // Chrome trusts only the ephemeral fixture key. Independently, the Node
    // checks use CA and hostname validation for each of the four TLS origins.
    browserArgs: [
      "--host-resolver-rules=MAP *.test 127.0.0.1",
      "--no-proxy-server",
      "--ignore-certificate-errors-spki-list=" + pin,
    ],
    async verify(app) {
      attach(app);
      const env = {
        RELAY_PLAYGROUND_ORIGIN: publicOrigins.playground,
        RELAY_AIRLINE_ORIGIN: publicOrigins.airline,
        RELAY_HOTEL_ORIGIN: publicOrigins.hotel,
        RELAY_TRANSPORT_ORIGIN: publicOrigins.transport,
        RELAY_PROVIDER_DATA: directory,
      };
      assert.deepEqual(playgroundSettings(env).publicOrigins, publicOrigins);
      assert.equal(playgroundSettings({}).publicOrigins, undefined);
      assert.throws(
        () =>
          playgroundSettings({
            RELAY_PLAYGROUND_ORIGIN: publicOrigins.playground,
          }),
        /HTTPS origin/,
      );
      assert.throws(
        () =>
          playgroundSettings({
            ...env,
            RELAY_AIRLINE_ORIGIN: publicOrigins.airline + "/",
          }),
        /HTTPS origin/,
      );
      assert.throws(
        () =>
          playgroundSettings({
            ...env,
            RELAY_HOTEL_ORIGIN: publicOrigins.airline,
          }),
        /distinct public origins/,
      );
      assert.throws(
        () => playgroundSettings({ ...env, RELAY_PROVIDER_DATA: "relative" }),
        /absolute path/,
      );
      assert.throws(
        () => playgroundSettings({ ...env, RELAY_PLAYGROUND_PORT: "0" }),
        /nonzero upstream ports/,
      );
      for (const origin of Object.values(publicOrigins)) {
        const health = await request(origin, "/healthz");
        assert.equal(health.status, 200);
        assert.deepEqual(JSON.parse(health.body), { status: "ready" });
      }
      const config = await request(app.origin, "/config.json");
      assert.deepEqual(JSON.parse(config.body), app.origins);
      const airport = app.origins.airline;
      const manifest = await request(airport, "/agent-manifest.json", {
        headers: { Origin: app.origin },
      });
      assert.equal(manifest.headers["access-control-allow-origin"], app.origin);
      const other = await request(airport, "/agent-manifest.json", {
        headers: { Origin: "https://unlisted.example" },
      });
      assert.equal(other.headers["access-control-allow-origin"], undefined);
      const bridge = await request(airport, "/bridge.html");
      assert.ok(
        bridge.headers["content-security-policy"].includes(
          "frame-ancestors " + app.origin,
        ),
      );
      const session = await request(airport, "/api/site");
      const [cookie] = session.headers["set-cookie"];
      assert.match(
        cookie,
        /^__Host-relay_airline=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Secure$/,
      );
      const forbidden = await request(airport, "/api/reset", {
        method: "POST",
        body: "{}",
        headers: {
          Origin: app.origin,
          "Content-Type": "application/json",
          "X-Forwarded-Host": new URL(airport).host,
        },
      });
      assert.equal(forbidden.status, 403);
      const ownWrite = await request(airport, "/api/reset", {
        method: "POST",
        body: "{}",
        headers: {
          Origin: airport,
          Cookie: cookie.split(";")[0],
          "Content-Type": "application/json",
        },
      });
      assert.equal(ownWrite.status, 200);
      const wrongHost = await fetch(app.upstreams.airline + "/healthz", {
        headers: { Host: "invalid.example" },
      });
      assert.equal(wrongHost.status, 421);
      console.log(
        "PASS HTTPS configuration: health, origin disclosure, host validation, cookie protection, CORS, and same-origin writes",
      );
    },
    close: () =>
      new Promise((done) => {
        gateway.close(done);
        gateway.closeAllConnections();
      }),
  };
}
