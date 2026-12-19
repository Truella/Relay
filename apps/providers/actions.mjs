import { actionDefinitions } from "./schema.mjs";

export function registerActions(registry) {
  const params = new URL(import.meta.url).searchParams;
  const callers = params.getAll("caller");
  for (const definition of actionDefinitions(params.get("provider"))) {
    registry.register({
      ...definition,
      inputSchema: {
        ...definition.inputSchema,
        properties: {
          ...definition.inputSchema.properties,
          demoSession: { type: "string", maxLength: 36 },
          demoScenario: { type: "string", maxLength: 20 },
        },
      },
      availability: "top-level",
      callerOrigins: callers,
      async execute({ demoSession, demoScenario, ...input }, { requestId }) {
        const response = await fetch("/api/action", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: definition.name,
            input,
            requestId,
            demoSession,
            demoScenario,
          }),
        });
        if (!response.ok)
          throw new Error("Provider response could not be verified");
        return response.json();
      },
    });
  }
}
