import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright";
import { startPlayground } from "../../apps/playground/server.mjs";
import { httpsGateway } from "./https-fixture.mjs";

const parent = resolve(process.env.RELAY_TEST_DATA ?? ".relay-provider-data");
await mkdir(parent, { recursive: true });
const directory = await mkdtemp(resolve(parent, "phase-5-"));
const gateway =
  process.env.RELAY_TEST_HTTPS === "1"
    ? await httpsGateway(directory)
    : undefined;
let app;
let browser;
const ledger = (name) => {
  const db = new DatabaseSync(resolve(directory, name + ".sqlite"), {
    readOnly: true,
  });
  try {
    return db
      .prepare("SELECT request, response FROM ledger ORDER BY rowid")
      .all()
      .map(({ request, response }) => ({
        request,
        receipt: JSON.parse(response),
      }));
  } finally {
    db.close();
  }
};
const launch = () =>
  startPlayground({
    checkout: process.env.NSDEPLOY_DIR,
    directory,
    port: 0,
    providerPorts: [0, 0, 0],
    publicOrigins: gateway?.publicOrigins,
  });
try {
  app = await launch();
  await gateway?.verify(app);
  browser = await chromium.launch({
    ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}),
    args: gateway?.browserArgs ?? [],
  });
  const context = await browser.newContext();
  context.setDefaultTimeout(12000);
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  const click = (target, name) =>
    target.getByRole("button", { name, exact: true }).click();
  const visible = (target, message) =>
    target.getByText(message, { exact: true }).waitFor({ state: "visible" });
  const capture = async (name) => {
    if (process.env.RELAY_DEMO_FRAMES) {
      await mkdir(process.env.RELAY_DEMO_FRAMES, { recursive: true });
      await page.screenshot({
        path: resolve(process.env.RELAY_DEMO_FRAMES, name + ".png"),
        fullPage: true,
        animations: "disabled",
      });
    }
  };
  async function review(scenario, estimate = "₦325,000") {
    await page.getByLabel("Scenario").selectOption(scenario);
    await click(page, "Review plan");
    await visible(
      page,
      "Revision 0 · " +
        {
          normal: "Normal trip",
          "hotel-failure": "Hotel unavailable",
          "lost-flight": "Flight response lost",
        }[scenario],
    );
    await page
      .getByText("Depends on Flight and Hotel", { exact: true })
      .waitFor();
    assert.equal(await page.locator("#estimate").textContent(), estimate);
  }
  async function action(provider, { contact = true, write = true } = {}) {
    if (contact) await click(page, "Allow contact");
    await click(page, "Confirm actions");
    const pending = context.waitForEvent("page");
    await click(page, "Open action site");
    const popup = await pending;
    await popup.waitForURL(app.origins[provider] + "/bridge.html");
    if (write) {
      const closed = popup.waitForEvent("close");
      await click(popup, "Confirm actions");
      await closed;
    }
  }
  async function startPair() {
    await click(page, "Run trip");
    await click(page, "Approve action");
    await click(page, "Approve action");
    await action("airline");
    await action("hotel");
  }
  async function newDemo() {
    await click(page, "Start a new demo");
    await click(page, "New demo");
    await visible(page, "Fresh demo ready. Review a new plan.");
  }
  async function expectTrip(amount) {
    await visible(page, "Trip status: Completed.");
    assert.equal(await page.locator("#committed").textContent(), amount);
  }

  await page.goto(app.origin);
  await visible(page, "Choose a scenario and review your plan.");
  await page.getByRole("link", { name: "Quickstart", exact: true }).click();
  await page
    .getByRole("heading", { name: "Relay quickstart", exact: true })
    .waitFor();
  await page.getByRole("link", { name: "Back to the Playground" }).click();
  await visible(page, "Choose a scenario and review your plan.");
  await review("normal");
  assert.equal(
    ledger("airline").length +
      ledger("hotel").length +
      ledger("transport").length,
    0,
  );
  await startPair();
  await click(page, "Approve action");
  await action("transport");
  await expectTrip("₦325,000");
  const flightRecord = await page
    .getByRole("link", { name: "Open flight record" })
    .getAttribute("href");
  const receipt = await context.newPage();
  await receipt.goto(flightRecord);
  await visible(receipt, "reserved");
  await receipt.close();
  const firstRide = ledger("transport")[0].receipt;
  assert.equal(firstRide.output.hotelAddress, "10 Demo Garden Road, Abuja");
  assert.equal(firstRide.output.arrivalAirport, "ABV");
  console.log(
    "PASS V19: reviewed the plan, approved all provider writes, and matched the total and ride bindings to durable records",
  );

  await newDemo();
  await review("hotel-failure");
  await startPair();
  await visible(page, "Trip status: Recovery required.");
  await page
    .getByText(
      "Garden House was unavailable. The flight receipt is preserved. The airport ride remains blocked.",
      { exact: true },
    )
    .waitFor();
  assert.equal(await page.locator("#committed").textContent(), "₦180,000");
  assert.equal(ledger("transport").length, 1);
  await capture("01-hotel-failed");
  await click(page, "Find an alternate hotel");
  await page.getByText(/The coordinator proposed Terrace House/).waitFor();
  await capture("02-replacement");
  await click(page, "Accept replacement");
  await click(page, "Accept hotel");
  await visible(page, "Revision 1 · Hotel unavailable");
  await click(page, "Resume trip");
  await click(page, "Approve action");
  await action("hotel", { contact: false });
  await click(page, "Approve action");
  await action("transport");
  await expectTrip("₦340,000");
  await capture("03-recovered");
  assert.equal(ledger("airline").length, 2);
  assert.equal(
    ledger("transport")[1].receipt.output.hotelAddress,
    "25 Demo Terrace Lane, Abuja",
  );
  assert.deepEqual(
    ledger("hotel").map(({ receipt }) => receipt.status),
    ["reserved", "rejected", "reserved"],
  );
  const previousFlight = await context.newPage();
  await previousFlight.goto(flightRecord);
  await visible(previousFlight, "reserved");
  await previousFlight.close();
  console.log(
    "PASS V20: hotel failure preserved the flight, blocked dispatch, and recovered with a newly approved address in an isolated demo",
  );

  await newDemo();
  await review("lost-flight");
  await startPair();
  await visible(page, "Trip status: Interrupted.");
  assert.equal(ledger("airline").length, 3);
  await page.reload();
  await visible(
    page,
    "Saved trip restored. Verify any interrupted provider action before continuing.",
  );
  await click(page, "Verify Flight");
  await action("airline", { write: false });
  await visible(
    page,
    "Provider verification recorded. Review the current operation states.",
  );
  await click(page, "Resume trip");
  await click(page, "Approve action");
  await action("transport");
  await expectTrip("₦325,000");
  assert.equal(ledger("airline").length, 3);
  console.log(
    "PASS reload: replay recovered the original flight by status without dispatching a second flight write",
  );

  const mobile = await browser.newContext({
    viewport: { width: 360, height: 800 },
    reducedMotion: "reduce",
  });
  const keyboard = await mobile.newPage();
  await keyboard.goto(app.origin);
  await visible(keyboard, "Choose a scenario and review your plan.");
  await keyboard.keyboard.press("Tab");
  assert.equal(
    await keyboard.locator(":focus").textContent(),
    "Skip to workspace",
  );
  await keyboard.keyboard.press("Enter");
  await keyboard.getByRole("button", { name: "Review plan" }).focus();
  await keyboard.keyboard.press("Enter");
  await keyboard.waitForFunction(
    () => window.document.activeElement?.id === "plan-title",
  );
  assert.equal(
    await keyboard.evaluate(
      () => window.document.documentElement.scrollWidth <= window.innerWidth,
    ),
    true,
  );
  assert.equal(
    await keyboard.evaluate(
      () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    ),
    true,
  );
  await keyboard
    .getByRole("list", { name: "Plan details" })
    .getByText("Depends on Flight and Hotel")
    .waitFor();
  await keyboard.getByRole("button", { name: "Run trip" }).focus();
  await keyboard.keyboard.press("Enter");
  await keyboard
    .getByRole("dialog", { name: "Review provider action" })
    .waitFor();
  await keyboard.keyboard.press("Escape");
  await keyboard
    .getByRole("dialog", { name: "Review provider action" })
    .waitFor();
  await keyboard.keyboard.press("Escape");
  await visible(keyboard, "Trip status: Awaiting approval.");
  assert.equal(ledger("airline").length, 3);
  if (process.env.RELAY_PLAYGROUND_SCREENSHOT)
    await keyboard.screenshot({
      path: process.env.RELAY_PLAYGROUND_SCREENSHOT,
      fullPage: true,
    });
  console.log(
    "PASS V21 (automated): mobile layout, keyboard review and denial, textual dependencies, focus, and reduced-motion preference",
  );
  if (!gateway) {
    // Intercept OpenAI in Chromium. This exercises the actual nsDeploy SSE
    // and specialist dispatch path without using a live key or buying tokens.
    await newDemo();
    await page
      .getByLabel("Trip goal")
      .fill("Afternoon flight and Terrace House. Budget ₦350,000.");
    await review("normal", "₦335,000");
    await page.getByText(/Relay Air · AB200/).waitFor();
    await page.getByText(/Terrace House · ₦135,000/).waitFor();
    await newDemo();
    const turns = [];
    await page.route(
      "https://api.openai.com/v1/chat/completions",
      async (route) => {
        const { messages, tools } = route.request().postDataJSON();
        const last = messages.at(-1);
        const latestUser =
          messages.filter(({ role }) => role === "user").at(-1)?.content ?? "";
        const recovery = latestUser.includes('"task":"recovery"');
        let delta;
        let finish = "stop";
        if (last.role === "tool") {
          turns.push(recovery ? "recovery response" : "plan response");
          delta = {
            content: recovery
              ? '{"itemId":"courtyard"}'
              : '{"flightId":"AB200","hotelId":"garden"}',
          };
        } else if (
          tools?.some(
            ({ function: tool }) => tool.name === "catalog_specialist",
          )
        ) {
          assert.ok(latestUser.includes("Courtyard Lodge"));
          turns.push(recovery ? "recovery delegation" : "plan delegation");
          delta = {
            tool_calls: [
              {
                index: 0,
                id: "catalog-call",
                type: "function",
                function: {
                  name: "catalog_specialist",
                  arguments: JSON.stringify({
                    request: "Evaluate this catalog for the given trip.",
                  }),
                },
              },
            ],
          };
          finish = "tool_calls";
        } else {
          turns.push("specialist");
          delta = {
            content:
              "Use the supplied catalog and honor the Courtyard Lodge preference.",
          };
        }
        await route.fulfill({
          status: 200,
          contentType: "text/event-stream",
          body:
            "data: " +
            JSON.stringify({
              model: "gpt-4.1-mini",
              choices: [{ delta, finish_reason: finish }],
            }) +
            "\n\ndata: [DONE]\n\n",
        });
      },
    );
    await page
      .getByLabel("Trip goal")
      .fill(
        "An afternoon flight, Garden House first, Courtyard Lodge if unavailable. Budget ₦350,000.",
      );
    await page.getByLabel("Planning mode").selectOption("live");
    await page.getByLabel("OpenAI API key").fill("local-fixture-key");
    await review("hotel-failure", "₦320,000");
    await startPair();
    await visible(page, "Trip status: Recovery required.");
    await click(page, "Find an alternate hotel");
    await page.getByText(/The coordinator proposed Courtyard Lodge/).waitFor();
    await click(page, "Accept replacement");
    await click(page, "Accept hotel");
    await click(page, "Resume trip");
    await click(page, "Approve action");
    await action("hotel", { contact: false });
    await click(page, "Approve action");
    await action("transport");
    await expectTrip("₦325,000");
    assert.equal(
      ledger("transport").at(-1).receipt.output.hotelAddress,
      "18 Demo Courtyard Street, Abuja",
    );
    assert.deepEqual(turns, [
      "plan delegation",
      "specialist",
      "plan response",
      "recovery delegation",
      "specialist",
      "recovery response",
    ]);
    assert.equal(
      await page.evaluate(() =>
        JSON.stringify(window.localStorage).includes("local-fixture-key"),
      ),
      false,
    );
    console.log(
      "PASS planning: goal changes the demo plan; intercepted model turns delegated to a specialist and executed a different approved replacement",
    );
  }
  if (gateway) {
    await app.close();
    app = undefined;
    app = await launch();
    gateway.attach(app);
    const reopened = await context.newPage();
    await reopened.goto(flightRecord);
    await visible(reopened, "reserved");
    assert.equal(ledger("airline").length, 3);
    console.log(
      "PASS HTTPS restart: the original provider receipt survived a complete backend restart",
    );
  }
} finally {
  await browser?.close();
  await app?.close();
  await gateway?.close();
}
