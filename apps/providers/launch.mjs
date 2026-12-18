import { resolve } from "node:path";
import airline from "../airline/provider.mjs";
import hotel from "../hotel/provider.mjs";
import transport from "../transport/provider.mjs";
import { pinnedRuntime, prepareProvider, serveProvider } from "./site.mjs";

const runtime = pinnedRuntime(process.env.NSDEPLOY_DIR);
const directory = resolve(
  process.env.RELAY_PROVIDER_DATA ?? ".relay-provider-data",
);
const callers = (process.env.RELAY_CALLER_ORIGINS ?? "")
  .split(",")
  .filter(Boolean);
const stores = [];
const servers = [];

async function close() {
  await Promise.all(servers.map((server) => server.close()));
  for (const store of stores) store.close();
}

try {
  const keys = {};
  for (const [index, provider] of [airline, hotel, transport].entries()) {
    const store = await prepareProvider(
      provider,
      resolve(directory, provider.id + ".sqlite"),
      keys,
    );
    stores.push(store);
    keys[provider.id] = store.publicKey;
    servers.push(
      await serveProvider({
        provider,
        store,
        runtime,
        callers,
        port: Number(
          process.env["RELAY_" + provider.id.toUpperCase() + "_PORT"] ??
            4101 + index,
        ),
      }),
    );
    console.log(provider.name + " " + servers.at(-1).origin);
  }
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => {
      void close();
    });
} catch (error) {
  await close();
  throw error;
}
