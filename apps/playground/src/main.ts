import "./style.css";
import { BrowserJournal, createRelay, WorkflowBusyError } from "@relay/core";
import type {
  Operation,
  OperationSnapshot,
  WorkflowEvent,
  WorkflowSnapshot,
} from "@relay/core";
import {
  items,
  names,
  preset,
  scenarios,
  tripAdapter,
  tripPlan,
} from "./trip.js";
import type { Origins, Scenario, Session } from "./trip.js";

import { selectReplacement, selectTrip } from "./planner.js";
import type { Planner } from "./planner.js";

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}
function text<K extends keyof HTMLElementTagNameMap>(tag: K, value: string) {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
}
const goal = element<HTMLTextAreaElement>("goal");
const scenario = element<HTMLSelectElement>("scenario");
const mode = element<HTMLSelectElement>("planner-mode");
const modelKey = element<HTMLInputElement>("model-key");
const planner = (): Planner =>
  mode.value === "live"
    ? { mode: "live", key: modelKey.value }
    : { mode: "demo" };
mode.addEventListener("change", () => {
  element("live-settings").hidden = mode.value !== "live";
  if (mode.value !== "live") modelKey.value = "";
});
const hotelLabel = (id: unknown) => items[String(id)] ?? "the hotel";
const button = (id: string) => element<HTMLButtonElement>(id);
const money = (minor: number) =>
  new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    maximumFractionDigits: 0,
  }).format(minor / 100);
const human = (value: string) =>
  value.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
const savedKey = "relay-playground-active-v1";
const journal = new BrowserJournal("relay-playground-v1");
let relay: ReturnType<typeof createRelay> | undefined;
let active: Session | undefined;
let origins: Origins;
let snapshot: WorkflowSnapshot | null = null;
let events: WorkflowEvent[] = [];
let replacement: Operation | undefined;
let busy = true;
let controller: AbortController | undefined;
let refreshSerial = 0;
let unsubscribe: (() => void) | undefined;

const feedback = (message: string) => {
  element("feedback").textContent = message;
};

function ask(title: string, message: string, accept: string): Promise<boolean> {
  return new Promise((resolve) => {
    const previous = document.activeElement;
    const dialog = document.createElement("dialog");
    const heading = text("h2", title);
    heading.id = "confirmation-title";
    dialog.setAttribute("aria-labelledby", heading.id);
    const form = document.createElement("form");
    form.method = "dialog";
    form.className = "button-row";
    for (const [value, label] of [
      ["cancel", "Cancel"],
      ["confirm", accept],
    ] as const) {
      const choice = text("button", label);
      choice.value = value;
      if (value === "cancel") {
        choice.className = "quiet";
        choice.autofocus = true;
      }
      form.append(choice);
    }
    dialog.append(heading, text("p", message), form);
    dialog.addEventListener(
      "close",
      () => {
        const allowed = dialog.returnValue === "confirm";
        dialog.remove();
        if (previous instanceof HTMLElement && previous.isConnected)
          previous.focus();
        resolve(allowed);
      },
      { once: true },
    );
    document.body.append(dialog);
    dialog.showModal();
  });
}

function operationStatus(item: OperationSnapshot): string {
  if (item.state === "blocked" && item.blockedReason === "dependency")
    return "Blocked · waiting for dependencies";
  if (item.state === "blocked" && item.blockedReason === "approval")
    return "Approval needed";
  if (item.state === "running") return "In progress · check approval prompts";
  if (item.state === "unknown") return "Unknown · verify with the provider";
  if (item.state === "failed") return "Provider rejected";
  return human(item.state);
}

function renderOperations(operations: OperationSnapshot[]) {
  const list = element("operations");
  list.replaceChildren();
  for (const item of operations) {
    const { operation } = item;
    const status = operationStatus(item);
    element("graph-" + operation.id).textContent = status;
    const row = document.createElement("li");
    row.dataset.operation = operation.id;
    const line = document.createElement("div");
    line.className = "operation-line";
    const name = text("strong", names[operation.id] ?? operation.id);
    const state = text("span", status);
    state.className = "status-" + item.state;
    line.append(name, state);
    const label = String(operation.input.itemId);
    const summary = text(
      "span",
      (items[label] ?? label) +
        (operation.cost ? " · " + money(operation.cost.amountMinor) : ""),
    );
    summary.className = "detail";
    row.append(line, summary);
    if (operation.dependsOn.length) {
      const deps = text(
        "span",
        "Depends on " +
          operation.dependsOn.map((id) => names[id] ?? id).join(" and "),
      );
      deps.className = "detail";
      row.append(deps);
    }
    const attempt = snapshot?.attempts.find(
      ({ id }) => id === item.currentAttemptId,
    );
    if (attempt?.outcome?.status === "failed") {
      const reason = text("span", human(attempt.outcome.reason));
      reason.className = "detail";
      row.append(reason);
    }
    if (
      item.state === "unknown" ||
      (item.state === "compensation_failed" && item.blockedReason === "unknown")
    ) {
      const verify = text(
        "button",
        "Verify " + (names[operation.id] ?? operation.id),
      );
      verify.type = "button";
      verify.className = "quiet";
      verify.disabled = busy;
      verify.addEventListener("click", () => {
        void act(async () => {
          if (item.state === "unknown")
            await relay!.reconcile(active!.id, operation.id);
          else await relay!.reconcileCompensation(active!.id, operation.id);
          feedback(
            "Provider verification recorded. Review the current operation states.",
          );
        }, "Checking provider status…");
      });
      row.append(verify);
    }
    list.append(row);
  }
}

function renderReceipts(operations: OperationSnapshot[]) {
  const list = element("receipts");
  list.replaceChildren();
  for (const item of operations) {
    if (!item.receipt) continue;
    const row = document.createElement("li");
    const recordPath = item.receipt.evidence.recordPath;
    row.append(text("strong", names[item.operation.id] ?? item.operation.id));
    if (
      typeof recordPath === "string" &&
      /^\/records\/[a-f0-9-]{36}\?demo=[a-f0-9-]{36}$/.test(recordPath)
    ) {
      row.append(" · ");
      const link = text(
        "a",
        "Open " +
          (names[item.operation.id] ?? item.operation.id).toLowerCase() +
          " record",
      );
      link.href = new URL(recordPath, item.operation.providerOrigin).href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      row.append(link);
    }
    for (const field of ["arrivalAirport", "arrivalTime", "hotelAddress"]) {
      const value = item.output?.[field];
      if (typeof value === "string") {
        const detail = text("span", value);
        detail.className = "detail";
        row.append(detail);
      }
    }
    list.append(row);
  }
  if (!list.children.length)
    list.append(
      text("li", "Receipts appear here after provider verification."),
    );
}

function renderTimeline() {
  const list = element("events");
  list.replaceChildren();
  if (!events.length) list.append(text("li", "No activity yet."));
  for (const { type, payload, timestamp } of events.slice().reverse()) {
    const row = document.createElement("li");
    const operation =
      typeof payload.operationId === "string"
        ? names[payload.operationId]
        : undefined;
    const state =
      typeof payload.status === "string" ? " · " + human(payload.status) : "";
    row.append(
      text(
        "strong",
        [operation, human(type)].filter(Boolean).join(" · ") + state,
      ),
    );
    const time = text("time", new Date(timestamp).toLocaleTimeString());
    time.dateTime = timestamp;
    row.append(time);
    list.append(row);
  }
}

function recoveryEvent() {
  return events
    .slice()
    .reverse()
    .find(
      ({ type, payload }) =>
        type === "recovery_required" &&
        payload.revision === snapshot?.plan.revision &&
        payload.failedOperationId === "hotel",
    );
}

function render() {
  const operations = snapshot?.operations ?? [];
  const plan = snapshot?.plan;
  const status = snapshot?.status;
  button("review").disabled = busy || !!active;
  button("example").disabled = busy || !!active;
  goal.disabled = busy || !!active;
  scenario.disabled = busy || !!active;
  mode.disabled = busy;
  modelKey.disabled = busy;
  button("reset").hidden = !active;
  button("reset").disabled = busy;
  button("pause").hidden = !controller;
  button("pause").disabled = controller?.signal.aborted ?? false;
  for (const [id, label] of Object.entries({
    flight: "Pending",
    hotel: "Pending",
    ride: "Waits for flight + hotel",
  })) {
    element("graph-" + id).textContent = label;
  }
  element("revision").textContent = plan
    ? `Revision ${plan.revision} · ${scenarios[active!.scenario]}`
    : "Choose a scenario to review the itinerary.";
  element("workflow-state").textContent = status ? human(status) : "Draft";
  button("start").hidden =
    !plan ||
    Boolean(snapshot?.compensationRequested) ||
    !operations.some(({ state }) =>
      ["pending", "ready", "blocked"].includes(state),
    );
  button("start").disabled = busy;
  button("start").textContent = snapshot?.attempts.length
    ? "Resume trip"
    : "Run trip";
  button("reverse").hidden = !operations.some(
    ({ state }) => state === "succeeded",
  );
  button("reverse").disabled = busy;
  element("budget").textContent =
    plan?.constraints.budgetMinor === undefined
      ? "—"
      : money(plan.constraints.budgetMinor);
  element("estimate").textContent = plan
    ? money(
        plan.operations.reduce(
          (sum, item) => sum + (item.cost?.amountMinor ?? 0),
          0,
        ),
      )
    : "—";
  element("committed").textContent = money(
    operations.reduce((sum, item) => {
      const cost = item.receipt?.evidence.costMinor;
      return item.state !== "compensated" && typeof cost === "number"
        ? sum + cost
        : sum;
    }, 0),
  );
  element("exposure").hidden = !operations.some(
    ({ state }) => state === "unknown" || state === "compensation_failed",
  );
  const hotel = operations.find(({ operation }) => operation.id === "hotel");
  const event =
    hotel?.state === "failed" && !snapshot?.compensationRequested
      ? recoveryEvent()
      : undefined;
  element("recovery").hidden = !event;
  button("ask").hidden = !event || !!replacement;
  button("replace").hidden = !replacement || !event;
  button("ask").disabled = busy;
  button("replace").disabled = busy;
  if (event) {
    const preserved =
      Array.isArray(event.payload.preservedIds) &&
      event.payload.preservedIds.includes("flight");
    element("recovery-note").textContent = replacement
      ? "The coordinator proposed " +
        hotelLabel(replacement.input.itemId) +
        " for " +
        money(replacement.cost!.amountMinor) +
        ". Review and accept the replacement, then approve its dispatch."
      : hotelLabel(hotel?.operation.input.itemId) +
        " was unavailable." +
        (preserved ? " The flight receipt is preserved." : "") +
        " The airport ride remains blocked.";
  }
  renderOperations(operations);
  renderReceipts(operations);
  renderTimeline();
}

async function refresh() {
  if (!active || !relay) return;
  const ticket = ++refreshSerial;
  const [next, activity] = await Promise.all([
    relay.getSnapshot(active.id),
    journal.readEvents(active.id),
  ]);
  if (ticket !== refreshSerial) return;
  snapshot = next;
  events = activity;
  render();
}

async function attach(session: Session) {
  unsubscribe?.();
  const accepted = new Set<string>();
  const options = await tripAdapter(origins, session, async (origin) => {
    if (accepted.has(origin)) return true;
    const label =
      Object.entries(origins).find(([, value]) => value === origin)?.[0] ??
      "provider";
    const allowed = await ask(
      "Connect to " + human(label),
      "Allow Relay to contact " + origin + " to discover its provider actions?",
      "Allow contact",
    );
    if (allowed) accepted.add(origin);
    return allowed;
  });
  relay = createRelay({
    ...options,
    storage: journal,
    executor: journal.executor,
    async approve(scope) {
      const target =
        items[String(scope.input.itemId)] ??
        names[scope.operationId] ??
        scope.operationId;
      const total = scope.cost ? " for " + money(scope.cost.amountMinor) : "";
      const approval = await ask(
        scope.action === "cancel"
          ? "Review cancellation"
          : "Review provider action",
        (scope.action === "cancel" ? "Cancel " : "Reserve ") +
          target +
          total +
          " under revision " +
          scope.revision +
          "? The provider will also ask you to confirm.",
        "Approve action",
      );
      if (!approval) return;
      return {
        ...scope,
        runtimeReference: crypto.randomUUID(),
        expiresAt: new Date(Date.now() + 240_000).toISOString(),
      };
    },
  });
  unsubscribe = relay.subscribe(() => {
    void refresh().catch(() => feedback("Could not refresh the journal."));
  });
}

async function act(action: () => Promise<void>, working: string) {
  if (busy) return;
  busy = true;
  feedback(working);
  render();
  try {
    await action();
  } catch (error) {
    feedback(
      error instanceof Error
        ? error.message
        : "The operation could not finish.",
    );
  } finally {
    busy = false;
    try {
      await refresh();
    } catch {
      feedback("Could not read the journal.");
    }
    render();
  }
}

element("setup").addEventListener("submit", (event) => {
  event.preventDefault();
  void act(async () => {
    if (active) return;
    const requestedGoal = goal.value.trim();
    if (!requestedGoal) {
      feedback("Enter a trip goal or use the example.");
      goal.focus();
      return;
    }
    if (!Object.hasOwn(scenarios, scenario.value))
      throw new Error("Select a supported scenario.");
    const session = {
      id: crypto.randomUUID(),
      scenario: scenario.value as Scenario,
      goal: requestedGoal,
    };
    const selected = await selectTrip(requestedGoal, planner());
    await attach(session);
    await relay!.register(tripPlan(session, origins, selected));
    localStorage.setItem(savedKey, JSON.stringify(session));
    active = session;
    feedback(
      "Plan ready. Review the estimate and dependencies before running.",
    );
    element("plan-title").focus();
  }, "Preparing the plan…");
});

button("example").addEventListener("click", () => {
  goal.value = preset;
  goal.focus();
});
button("start").addEventListener("click", () => {
  void act(async () => {
    const stop = new AbortController();
    controller = stop;
    render();
    try {
      const final = await relay!.start(active!.id, stop.signal);
      feedback("Trip status: " + human(final.status) + ".");
    } finally {
      controller = undefined;
    }
  }, "Running approved provider actions…");
});
button("pause").addEventListener("click", () => {
  controller?.abort();
  feedback(
    "Stopping pending actions. Already dispatched actions keep their outcomes.",
  );
  render();
});
button("ask").addEventListener("click", () => {
  void act(async () => {
    const event = recoveryEvent();
    const original = snapshot?.operations.find(
      ({ operation }) => operation.id === "hotel",
    )?.operation;
    if (!event || !original) throw new Error("No hotel recovery is available.");
    if (!snapshot || !active) throw new Error("No active trip.");
    const flightAndRide = snapshot.plan.operations
      .filter(({ id }) => id !== "hotel")
      .reduce((sum, item) => sum + (item.cost?.amountMinor ?? 0), 0);
    const available =
      (snapshot.plan.constraints.budgetMinor ?? 0) - flightAndRide;
    const chosen = await selectReplacement(
      String(original.input.itemId),
      active.goal,
      event.payload,
      available,
      planner(),
    );
    replacement = {
      ...original,
      input: { itemId: chosen.id },
      cost: { currency: "NGN", amountMinor: chosen.costMinor },
    };
    element("recovery-title").focus();
    feedback("An alternate hotel is ready for review.");
  }, "Looking for an alternate hotel…");
});
button("replace").addEventListener("click", () => {
  void act(async () => {
    if (!replacement || !snapshot) return;
    if (
      !(await ask(
        "Accept replacement",
        "Approve " +
          hotelLabel(replacement.input.itemId) +
          " for " +
          money(replacement.cost!.amountMinor) +
          "? The original flight receipt stays in the plan.",
        "Accept hotel",
      ))
    ) {
      feedback("The current plan is unchanged.");
      return;
    }
    await relay!.proposeReplacement(
      active!.id,
      snapshot.plan.revision,
      "hotel",
      replacement,
    );
    replacement = undefined;
    element("plan-title").focus();
    feedback(
      "Replacement accepted. Resume the trip to approve the new dispatch.",
    );
  }, "Reviewing the replacement…");
});
button("reverse").addEventListener("click", () => {
  void act(async () => {
    if (
      !(await ask(
        "Cancel commitments",
        "Relay will verify each supported cancellation before reversing its dependencies.",
        "Review cancellations",
      ))
    ) {
      feedback("Commitments unchanged.");
      return;
    }
    const result = await relay!.requestCompensation(active!.id);
    feedback("Cancellation status: " + human(result.status) + ".");
  }, "Preparing cancellations…");
});
button("reset").addEventListener("click", () => {
  void act(async () => {
    if (
      !(await ask(
        "Start a new demo",
        "The new workflow gets its own provider sessions. Existing bookings stay in their current records.",
        "New demo",
      ))
    ) {
      feedback("Current demo kept.");
      return;
    }
    localStorage.removeItem(savedKey);
    unsubscribe?.();
    ++refreshSerial;
    active = undefined;
    snapshot = null;
    events = [];
    replacement = undefined;
    goal.value = preset;
    scenario.value = "normal";
    feedback("Fresh demo ready. Review a new plan.");
  }, "Preparing a new demo…");
});

async function boot() {
  const response = await fetch("/config.json");
  if (!response.ok) throw new Error("Could not load provider configuration.");
  origins = await response.json();
  if (
    !["airline", "hotel", "transport"].every((name) => {
      const origin = origins[name as keyof Origins];
      const url = typeof origin === "string" && URL.parse(origin);
      return (
        url &&
        origin === url.origin &&
        ["http:", "https:"].includes(url.protocol)
      );
    })
  )
    throw new Error("Invalid provider origins.");
  goal.value = preset;
  modelKey.value = "";
  const cached = localStorage.getItem(savedKey);
  if (cached) {
    const session = JSON.parse(cached) as Session;
    if (
      /^[a-f0-9-]{36}$/.test(session.id) &&
      Object.hasOwn(scenarios, session.scenario) &&
      typeof session.goal === "string"
    ) {
      active = session;
      goal.value = session.goal;
      scenario.value = session.scenario;
      await attach(session);
      const current = await relay!.getSnapshot(session.id);
      if (
        current?.operations.some(
          ({ state }) => state === "running" || state === "compensating",
        )
      ) {
        try {
          await relay!.restoreWorkflow(session.id);
        } catch (error) {
          if (!(error instanceof WorkflowBusyError)) throw error;
        }
      }
      await refresh();
      feedback(
        snapshot
          ? "Saved trip restored. Verify any interrupted provider action before continuing."
          : "Start a new demo to register a fresh trip.",
      );
    }
  } else feedback("Choose a scenario and review your plan.");
  busy = false;
  render();
}
render();
boot().catch((error) =>
  feedback(
    error instanceof Error ? error.message : "Could not start the Playground.",
  ),
);
