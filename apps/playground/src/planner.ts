import type { JsonObject } from "@relay/core";
import { NSDEPLOY_REVISION, runNsDeployCoordinator } from "@relay/agentic-web";

interface Listing extends JsonObject {
  id: string;
  label: string;
  costMinor: number;
  output: JsonObject;
  cancellable: boolean;
}
interface Catalog {
  airline: Listing[];
  hotel: Listing[];
  transport: Listing[];
}
export type Planner = { mode: "demo" } | { mode: "live"; key: string };
export interface TripSelection {
  flight: Listing;
  hotel: Listing;
  ride: Listing;
  budgetMinor: number;
}

async function catalog(): Promise<Catalog> {
  const response = await fetch("/catalog.json", { redirect: "error" });
  if (!response.ok) throw new Error("The trip catalog could not be loaded.");
  return response.json();
}

export function budgetFor(goal: string): number {
  const declaration =
    /(?:₦|\bNGN\s*|\bbudget(?:\s+(?:of|is|under))?\s*(?:[:=]\s*)?)\s*([\d,]+(?:\.\d{1,2})?)\s*(k\b)?/i.exec(
      goal,
    );
  if (!declaration) return 35_000_000;
  const amount =
    Number(declaration[1]!.replaceAll(",", "")) * (declaration[2] ? 1000 : 1);
  const minor = Math.round(amount * 100);
  if (!Number.isSafeInteger(minor) || minor <= 0)
    throw new Error("Enter a valid positive budget in naira.");
  return minor;
}

async function modelProposal(
  key: string,
  task: JsonObject,
): Promise<Record<string, unknown>> {
  if (!key.trim())
    throw new Error(
      "Enter an OpenAI key for live planning, or select deterministic mode.",
    );
  try {
    const response = await runNsDeployCoordinator(task, {
      runtimeRevision: NSDEPLOY_REVISION,
      router: "https://api.openai.com/v1",
      model: "gpt-4.1-mini",
      key: key.trim(),
    });
    const text = response.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("Invalid proposal");
    return parsed as Record<string, unknown>;
  } catch {
    // Runtime errors may contain provider responses. Keep them out of the UI.
    throw new Error(
      "Live planning did not return a usable proposal. Check your OpenAI key or retry in deterministic mode.",
    );
  }
}

export async function selectTrip(
  goal: string,
  planner: Planner,
): Promise<TripSelection> {
  const inventory = await catalog();
  const budgetMinor = budgetFor(goal);
  const ride = inventory.transport.find(({ id }) => id === "airport-ride");
  let flightId: unknown;
  let hotelId: unknown;
  if (planner.mode === "live") {
    const proposal = await modelProposal(planner.key, {
      task: "plan",
      goal,
      budgetMinor,
      catalog: { ...inventory },
    });
    ({ flightId, hotelId } = proposal);
  } else {
    flightId = /\b(?:ab200|afternoon|cheaper flight)\b/i.test(goal)
      ? "AB200"
      : "AB100";
    hotelId = /\bterrace\b/i.test(goal)
      ? "terrace"
      : /\bcourtyard\b/i.test(goal)
        ? "courtyard"
        : "garden";
  }
  const flight = inventory.airline.find(({ id }) => id === flightId);
  const hotel = inventory.hotel.find(({ id }) => id === hotelId);
  if (!flight || !hotel || !ride)
    throw new Error(
      "The proposed itinerary contains an item outside the provider catalog.",
    );
  if (flight.costMinor + hotel.costMinor + ride.costMinor > budgetMinor) {
    throw new Error(
      "This itinerary exceeds the requested budget. Adjust the goal before reviewing.",
    );
  }
  return { flight, hotel, ride, budgetMinor };
}

export async function selectReplacement(
  originalId: string,
  goal: string,
  context: JsonObject,
  availableMinor: number,
  planner: Planner,
): Promise<Listing> {
  const inventory = await catalog();
  const candidates = inventory.hotel.filter(
    ({ id, costMinor }) => id !== originalId && costMinor <= availableMinor,
  );
  if (!candidates.length)
    throw new Error("No alternative hotel fits the remaining trip budget.");
  const itemId =
    planner.mode === "live"
      ? (
          await modelProposal(planner.key, {
            task: "recovery",
            goal,
            context: {
              failedOperationId: context.failedOperationId ?? null,
              reason: context.reason ?? null,
              preservedIds: context.preservedIds ?? [],
              blockedIds: context.blockedIds ?? [],
              allowedActions: context.allowedActions ?? [],
            },
            budgetMinor: availableMinor,
            catalog: candidates,
          })
        ).itemId
      : (candidates.find(({ id }) => id === "terrace")?.id ??
        candidates[0]?.id);
  const chosen = candidates.find(({ id }) => id === itemId);
  if (!chosen)
    throw new Error(
      "No valid replacement was proposed. The confirmed bookings are unchanged.",
    );
  return chosen;
}
