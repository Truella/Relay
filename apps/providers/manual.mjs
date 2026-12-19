const demoSession =
  new URLSearchParams(location.search).get("demo") ?? undefined;
const by = (id) => document.getElementById(id);
const message = (value) => {
  by("message").textContent = value;
};
const text = (tag, value) => {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
};
const money = (minor) =>
  new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
  }).format(minor / 100);
async function request(path, body) {
  const response = await fetch(
    path,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  if (!response.ok)
    throw new Error(
      response.status === 404
        ? "Record not found in this session."
        : "The provider could not confirm the request.",
    );
  return response.json();
}
const action = (name, input, requestId = crypto.randomUUID()) =>
  request("/api/action", { action: name, input, requestId, demoSession });

function formHandler(id, handle) {
  by(id).addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = event.submitter;
    if (button) button.disabled = true;
    try {
      await handle(Object.fromEntries(new FormData(event.target)));
    } catch (error) {
      message(error.message);
    } finally {
      if (button) button.disabled = false;
    }
  });
}

function recordLink(record) {
  const link = text("a", record.label + " · " + record.status);
  link.href = record.recordPath;
  return link;
}

function renderReceipt(container, record) {
  container.replaceChildren();
  if (!record?.recordPath) {
    container.append(
      text(
        "p",
        record?.status === "rejected"
          ? "Request rejected · " + record.reason
          : "Outcome unknown.",
      ),
    );
    return;
  }
  const fields = document.createElement("dl");
  for (const [label, value] of Object.entries({
    Status: record.status,
    Item: record.label,
    "Original price": money(record.costMinor),
    "Cancellation policy": record.cancellable
      ? "Cancellable"
      : "Non-cancellable",
    "Request ID": record.requestId,
    "Receipt ID": record.receiptId,
    ...record.output,
  }))
    fields.append(text("dt", label), text("dd", value));
  container.append(recordLink(record), fields);
}

async function refreshRecords() {
  const { records } = await request("/api/site");
  by("reservations").replaceChildren(
    ...records.map((record) => {
      const row = document.createElement("li");
      row.append(recordLink(record));
      return row;
    }),
  );
  if (!records.length)
    by("reservations").append(text("li", "No reservations in this session."));
}

async function search(query) {
  const items = await action("search_inventory", query ? { query } : {});
  const list = document.createElement("ul");
  const options = by("booking").elements.itemId;
  options.replaceChildren();
  for (const item of items) {
    const details = [
      item.label,
      money(item.costMinor),
      item.remaining + " available",
      item.cancellable ? "Cancellable" : "Non-cancellable",
      ...Object.values(item.output),
    ];
    list.append(text("li", details.join(" · ")));
    const option = new Option(
      item.label + " · " + money(item.costMinor),
      item.id,
    );
    option.disabled = item.remaining === 0;
    options.add(option);
  }
  by("inventory").replaceChildren(
    items.length ? list : text("p", "No matching inventory."),
  );
  by("booking").querySelector("button").disabled = !items.some(
    ({ remaining }) => remaining > 0,
  );
}

async function showRecord(id) {
  by("record").hidden = false;
  const container = by("record-content");
  const record = await request(
    "/api/records/" +
      id +
      (demoSession ? "?demo=" + encodeURIComponent(demoSession) : ""),
  );
  renderReceipt(container, record);
  if (record.status === "cancelled" || !record.cancellable) return;
  const cancel = text("button", "Cancel reservation");
  cancel.addEventListener("click", async () => {
    if (!window.confirm("Cancel this synthetic reservation?")) return;
    cancel.disabled = true;
    const requestId = crypto.randomUUID() + ":0";
    try {
      const result = await action("cancel", { receiptId: id }, requestId);
      message(
        result.status === "cancelled"
          ? "Reservation cancelled."
          : "Cancellation not confirmed · " + result.reason,
      );
      await showRecord(id);
    } catch {
      message(
        "Cancellation outcome unknown for request " +
          requestId +
          ". Reopen the record or look up the request before retrying.",
      );
    } finally {
      cancel.disabled = false;
    }
  });
  container.append(cancel);
}

async function boot() {
  const site = await request("/api/site");
  by("name").textContent = site.name;
  document.title = site.name;
  if (location.pathname.startsWith("/records/")) {
    try {
      await showRecord(location.pathname.split("/").at(-1));
    } catch (error) {
      message(error.message);
    }
    return;
  }
  by("home").hidden = false;
  if (site.id === "transport") {
    for (const [name, label] of [
      ["arrivalAirport", "Arrival airport"],
      ["arrivalTime", "Arrival time"],
      ["hotelAddress", "Hotel address"],
      ["flightProof", "Flight proof from reservation record"],
      ["hotelProof", "Hotel proof from reservation record"],
    ]) {
      const field = text("label", label);
      const input = document.createElement(
        name.endsWith("Proof") ? "textarea" : "input",
      );
      input.name = name;
      input.required = true;
      field.append(input);
      by("ride-fields").append(field);
    }
  }

  const names = {
    normal: "Normal",
    unavailable: "Unavailable before booking",
    drop: "Lose booking response after commit",
    delay: "Delay write response",
    "status-unavailable": "Status temporarily unavailable",
    "no-cancel": "Cancellation unsupported",
    "cancel-drop": "Lose cancellation response after commit",
  };
  for (const fault of site.faults)
    by("fault").elements.fault.add(
      new Option(names[fault], fault, false, fault === site.fault),
    );

  formHandler("search", ({ query }) => search(query));
  formHandler("booking", async (input) => {
    const label = by("booking").elements.itemId.selectedOptions[0]?.textContent;
    if (
      !label ||
      !window.confirm("Reserve " + label + "? Synthetic booking only.")
    )
      return;
    const requestId = crypto.randomUUID() + ":0";
    try {
      const result = await action("reserve", input, requestId);
      if (result.status === "reserved") location.assign(result.recordPath);
      else
        message(
          result.status === "rejected"
            ? "Reservation rejected · " + result.reason
            : "Outcome unknown for request " + requestId,
        );
    } catch {
      message(
        "Reservation outcome unknown for request " +
          requestId +
          ". Look it up before retrying.",
      );
    }
  });
  formHandler("lookup", async ({ requestId }) =>
    renderReceipt(
      by("lookup-result"),
      await action("get_status", { requestId }),
    ),
  );
  formHandler("fault", async ({ fault }) => {
    await request("/api/fault", { fault });
    message("Scenario applied to this session.");
  });
  by("reset").addEventListener("click", async () => {
    if (!window.confirm("Start a fresh synthetic session?")) return;
    try {
      await request("/api/reset", {});
      location.reload();
    } catch (error) {
      message(error.message);
    }
  });
  await Promise.all([search(""), refreshRecords()]);
}
boot().catch((error) => message(error.message));
