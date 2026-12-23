import { isAbsolute, resolve } from "node:path";

const originVariables = {
  playground: "RELAY_PLAYGROUND_ORIGIN",
  airline: "RELAY_AIRLINE_ORIGIN",
  hotel: "RELAY_HOTEL_ORIGIN",
  transport: "RELAY_TRANSPORT_ORIGIN",
};

export function requireHttpsOrigin(value, label) {
  const url = typeof value === "string" ? URL.parse(value) : null;
  if (!url || url.protocol !== "https:" || url.origin !== value) {
    throw new Error(
      label +
        " must be an exact HTTPS origin, without a path or trailing slash",
    );
  }
  return value;
}

export function validatePublicOrigins(origins) {
  const values = Object.entries(originVariables).map(([key, label]) => [
    key,
    requireHttpsOrigin(origins[key], label),
  ]);
  if (new Set(values.map(([, origin]) => origin)).size !== values.length) {
    throw new Error(
      "The Playground and each provider require distinct public origins",
    );
  }
  return Object.fromEntries(values);
}

function port(value, label) {
  if (!/^\d+$/.test(String(value)) || Number(value) > 65535) {
    throw new Error(label + " must be an integer port from 0 to 65535");
  }
  return Number(value);
}

export function playgroundSettings(env) {
  const hosted = Object.values(originVariables).some(
    (key) => env[key] !== undefined,
  );
  const publicOrigins = hosted
    ? validatePublicOrigins(
        Object.fromEntries(
          Object.entries(originVariables).map(([key, label]) => [
            key,
            env[label],
          ]),
        ),
      )
    : undefined;
  if (
    hosted &&
    (!env.RELAY_PROVIDER_DATA || !isAbsolute(env.RELAY_PROVIDER_DATA))
  ) {
    throw new Error(
      "Set RELAY_PROVIDER_DATA to an absolute path on persistent storage",
    );
  }
  const playgroundPort = port(
    env.RELAY_PLAYGROUND_PORT ?? 3000,
    "RELAY_PLAYGROUND_PORT",
  );
  const providerPorts = ["AIRLINE", "HOTEL", "TRANSPORT"].map((name, index) => {
    const key = "RELAY_" + name + "_PORT";
    return port(env[key] ?? 4101 + index, key);
  });
  const listenerPorts = [playgroundPort, ...providerPorts];
  if (
    hosted &&
    (listenerPorts.includes(0) ||
      new Set(listenerPorts).size !== listenerPorts.length)
  ) {
    throw new Error(
      "Public mode requires four distinct nonzero upstream ports",
    );
  }
  return {
    checkout: env.NSDEPLOY_DIR,
    directory: resolve(
      env.RELAY_PROVIDER_DATA ?? ".relay-provider-data/playground",
    ),
    port: playgroundPort,
    providerPorts,
    publicOrigins,
  };
}
