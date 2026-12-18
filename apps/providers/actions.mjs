import { actionDefinitions } from "./schema.mjs";

export function registerActions(registry) {
  const params = new URL(import.meta.url).searchParams;
  const callers = params.getAll("caller");
  for (const definition of actionDefinitions(params.get("provider"))) {
    registry.register({
      ...definition,
      availability: "top-level",
      callerOrigins: callers,
      async execute(input, { requestId }) {
        const response = await fetch("/api/action", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: definition.name, input, requestId }),
        });
        if (!response.ok)
          throw new Error("Provider response could not be verified");
        return response.json();
      },
    });
  }
}
