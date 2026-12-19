import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign,
  verify,
} from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const currency = "NGN";

function transaction(db, work) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function proof(key, provider, fields) {
  const payload = Buffer.from(
    JSON.stringify({ provider, fields, expires: Date.now() + 86400000 }),
  );
  return (
    payload.toString("base64url") +
    "." +
    sign(null, payload, key).toString("base64url")
  );
}

function checkProof(token, publicKey, provider, fields) {
  if (!publicKey) return false;
  try {
    const parts = token.split(".");
    if (parts.length !== 2 || !parts.every((part) => /^[\w-]+$/.test(part)))
      return false;
    const payload = Buffer.from(parts[0], "base64url");
    const signature = Buffer.from(parts[1], "base64url");
    if (!verify(null, payload, publicKey, signature)) return false;
    const data = JSON.parse(payload.toString("utf8"));
    return (
      data.provider === provider &&
      data.expires > Date.now() &&
      Object.entries(fields).every(
        ([field, value]) => data.fields?.[field] === value,
      )
    );
  } catch {
    return false;
  }
}

export function openProviderStore(file, provider, trustedKeys = {}) {
  const db = new DatabaseSync(file, { timeout: 3000 });
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, active INTEGER NOT NULL DEFAULT 1, fault TEXT NOT NULL DEFAULT 'normal'
    );
    CREATE TABLE IF NOT EXISTS demo_scopes (
      owner TEXT REFERENCES sessions(id), scope TEXT NOT NULL, session TEXT REFERENCES sessions(id),
      scenario TEXT NOT NULL, PRIMARY KEY (owner, scope)
    );
    CREATE TABLE IF NOT EXISTS inventory (
      session TEXT REFERENCES sessions(id), item TEXT, remaining INTEGER NOT NULL CHECK (remaining >= 0),
      PRIMARY KEY (session, item)
    );
    CREATE TABLE IF NOT EXISTS reservations (
      id TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(id), item TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('reserved','cancelled')), payload TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ledger (
      session TEXT REFERENCES sessions(id), request TEXT, input TEXT NOT NULL, response TEXT NOT NULL,
      PRIMARY KEY (session, request)
    );
  `);

  try {
    transaction(db, () => {
      const identity = db
        .prepare("SELECT value FROM metadata WHERE key = 'provider'")
        .get();
      if (identity && identity.value !== provider.id)
        throw new Error("Database belongs to another provider");
      if (!identity)
        db.prepare("INSERT INTO metadata VALUES ('provider', ?)").run(
          provider.id,
        );
    });
  } catch (error) {
    db.close();
    throw error;
  }

  let privateKey;
  let publicKey;
  if (provider.id !== "transport") {
    const pem = transaction(db, () => {
      const existing = db
        .prepare("SELECT value FROM metadata WHERE key = 'proof-key'")
        .get();
      if (existing) return existing.value;
      const { privateKey } = generateKeyPairSync("ed25519");
      const generated = privateKey.export({ format: "pem", type: "pkcs8" });
      db.prepare("INSERT INTO metadata VALUES ('proof-key', ?)").run(generated);
      return generated;
    });
    privateKey = createPrivateKey(pem);
    publicKey = createPublicKey(privateKey).export({
      format: "pem",
      type: "spki",
    });
  }

  function createSession(fault = "normal") {
    const id = randomUUID();
    db.prepare("INSERT INTO sessions (id, fault) VALUES (?, ?)").run(id, fault);
    const insert = db.prepare("INSERT INTO inventory VALUES (?, ?, ?)");
    for (const item of provider.inventory)
      insert.run(id, item.id, item.capacity);
    return id;
  }

  function session(id) {
    return (
      id &&
      db
        .prepare("SELECT id, fault FROM sessions WHERE id = ? AND active = 1")
        .get(id)
    );
  }

  function findRecord(sessionId, id) {
    const row = db
      .prepare(
        "SELECT status, payload FROM reservations WHERE session = ? AND id = ?",
      )
      .get(sessionId, id);
    return row ? { ...JSON.parse(row.payload), status: row.status } : null;
  }

  function reserve(current, input, requestId, scope) {
    const item = provider.inventory.find(({ id }) => id === input.itemId);
    if (
      !item ||
      current.fault === "unavailable" ||
      (current.fault === "primary-unavailable" && input.itemId === "garden")
    )
      return rejected(requestId, "unavailable");
    if (
      provider.id === "transport" &&
      (input.arrivalAirport !== "ABV" ||
        !checkProof(input.flightProof, trustedKeys.airline, "airline", {
          arrivalAirport: input.arrivalAirport,
          arrivalTime: input.arrivalTime,
        }) ||
        !checkProof(input.hotelProof, trustedKeys.hotel, "hotel", {
          hotelAddress: input.hotelAddress,
        }))
    )
      return rejected(requestId, "unverified_trip");

    if (
      !db
        .prepare(
          "UPDATE inventory SET remaining = remaining - 1 WHERE session = ? AND item = ? AND remaining > 0",
        )
        .run(current.id, item.id).changes
    )
      return rejected(requestId, "unavailable");

    const receiptId = randomUUID();
    const output = { ...item.output };
    if (provider.id === "transport") {
      output.arrivalAirport = input.arrivalAirport;
      output.arrivalTime = input.arrivalTime;
      output.hotelAddress = input.hotelAddress;
    } else {
      output[provider.id === "airline" ? "flightProof" : "hotelProof"] = proof(
        privateKey,
        provider.id,
        item.output,
      );
    }
    const receipt = {
      requestId,
      receiptId,
      status: "reserved",
      itemId: item.id,
      label: item.label,
      currency,
      costMinor: item.costMinor,
      cancellable: item.cancellable !== false,
      output,
      recordPath: "/records/" + receiptId + (scope ? "?demo=" + scope : ""),
    };
    db.prepare("INSERT INTO reservations VALUES (?, ?, ?, 'reserved', ?)").run(
      receiptId,
      current.id,
      item.id,
      JSON.stringify(receipt),
    );
    return receipt;
  }

  function cancel(current, input, requestId) {
    const record = findRecord(current.id, input.receiptId);
    if (!record) return rejected(requestId, "no_record");
    const item = provider.inventory.find(({ id }) => id === record.itemId);
    if (current.fault === "no-cancel" || item?.cancellable === false)
      return rejected(requestId, "cancellation_unsupported");
    const changed = db
      .prepare(
        "UPDATE reservations SET status = 'cancelled' WHERE id = ? AND session = ? AND status = 'reserved'",
      )
      .run(record.receiptId, current.id);
    if (changed.changes)
      db.prepare(
        "UPDATE inventory SET remaining = remaining + 1 WHERE session = ? AND item = ?",
      ).run(current.id, record.itemId);
    return { ...record, requestId, status: "cancelled" };
  }

  function rejected(requestId, reason) {
    return { status: "rejected", requestId, reason };
  }

  function execute(sessionId, action, input, requestId, scope) {
    return transaction(db, () => {
      const current = session(sessionId);
      if (!current)
        return { result: { status: "unknown", reason: "session_unavailable" } };
      if (action === "search_inventory") {
        const slots = new Map(
          db
            .prepare("SELECT item, remaining FROM inventory WHERE session = ?")
            .all(sessionId)
            .map(({ item, remaining }) => [item, remaining]),
        );
        const query = input.query?.toLowerCase() ?? "";
        return {
          result: provider.inventory
            .filter(({ label }) => label.toLowerCase().includes(query))
            .map(({ id, label, costMinor, output, cancellable }) => ({
              id,
              label,
              costMinor,
              currency,
              output,
              cancellable: cancellable !== false,
              remaining: slots.get(id),
            })),
        };
      }
      if (action === "get_status") {
        const entry = db
          .prepare(
            "SELECT response FROM ledger WHERE session = ? AND request = ?",
          )
          .get(sessionId, input.requestId);
        if (current.fault === "status-unavailable" || !entry)
          return { result: { status: "unknown", requestId: input.requestId } };
        const previous = JSON.parse(entry.response);
        if (previous.status === "reserved") {
          // A reserve receipt is historical. A status lookup reflects the current reservation.
          return {
            result: findRecord(sessionId, previous.receiptId) ?? {
              status: "unknown",
              requestId: input.requestId,
            },
          };
        }
        return { result: previous };
      }
      if (!["reserve", "cancel"].includes(action))
        throw new Error("Unsupported action");
      const serialized = JSON.stringify([
        action,
        Object.entries(input).sort(([a], [b]) => a.localeCompare(b)),
      ]);
      const prior = db
        .prepare(
          "SELECT input, response FROM ledger WHERE session = ? AND request = ?",
        )
        .get(sessionId, requestId);
      if (prior) {
        return {
          result:
            prior.input === serialized
              ? JSON.parse(prior.response)
              : {
                  status: "conflict",
                  requestId,
                  reason: "request_payload_mismatch",
                },
        };
      }
      const result =
        action === "reserve"
          ? reserve(current, input, requestId, scope)
          : cancel(current, input, requestId);
      db.prepare("INSERT INTO ledger VALUES (?, ?, ?, ?)").run(
        sessionId,
        requestId,
        serialized,
        JSON.stringify(result),
      );
      const drop =
        (current.fault === "drop" && result.status === "reserved") ||
        (current.fault === "cancel-drop" && result.status === "cancelled");
      return { result, drop, delay: current.fault === "delay" };
    });
  }

  return {
    publicKey,
    session,
    newSession: () => transaction(db, createSession),
    reset(id) {
      return transaction(db, () => {
        db.prepare("UPDATE sessions SET active = 0 WHERE id = ?").run(id);
        return createSession();
      });
    },
    setFault(id, fault) {
      db.prepare(
        "UPDATE sessions SET fault = ? WHERE id = ? AND active = 1",
      ).run(fault, id);
    },
    demoSession(owner, scope, scenario) {
      return transaction(db, () => {
        const row = db
          .prepare(
            "SELECT session, scenario FROM demo_scopes WHERE owner = ? AND scope = ?",
          )
          .get(owner, scope);
        if (row)
          return scenario && row.scenario !== scenario
            ? null
            : session(row.session);
        if (!scenario) return null;
        const fault =
          scenario === "hotel-failure" && provider.id === "hotel"
            ? "primary-unavailable"
            : scenario === "lost-flight" && provider.id === "airline"
              ? "drop"
              : "normal";
        const id = createSession(fault);
        db.prepare("INSERT INTO demo_scopes VALUES (?, ?, ?, ?)").run(
          owner,
          scope,
          id,
          scenario,
        );
        return session(id);
      });
    },
    execute,
    findRecord,
    listRecords(id) {
      return db
        .prepare(
          "SELECT status, payload FROM reservations WHERE session = ? ORDER BY rowid DESC",
        )
        .all(id)
        .map(({ status, payload }) => ({ ...JSON.parse(payload), status }));
    },
    close: () => db.close(),
  };
}
