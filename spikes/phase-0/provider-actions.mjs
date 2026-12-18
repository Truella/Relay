export function registerActions(actions) {
  const id = { type: "string", minLength: 1 };
  actions.register({
    name: "reserve",
    description: "Persist a synthetic reservation",
    inputSchema: {
      type: "object",
      properties: {
        operation: { type: "string", enum: ["A", "B", "C", "lost", "reload", "denied"] },
        variant: { type: "string", enum: ["original", "alternate"] },
        arrival: id,
        address: id,
      },
      required: ["operation", "variant"],
    },
    effect: "write",
    availability: "bridge",
    callerOrigins: [new URL(import.meta.url).searchParams.get("caller")],
    async execute(input, { requestId }) {
      const response = await fetch("/reservations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId, ...input }),
      });
      if (!response.ok) throw new Error("Provider response could not be verified");
      return response.json();
    },
  });
  actions.register({
    name: "status",
    description: "Look up a synthetic reservation by its original request ID",
    inputSchema: { type: "object", properties: { requestId: id }, required: ["requestId"] },
    effect: "read",
    availability: "bridge",
    callerOrigins: [new URL(import.meta.url).searchParams.get("caller")],
    async execute({ requestId }) {
      const response = await fetch(`/status?requestId=${encodeURIComponent(requestId)}`);
      if (!response.ok) throw new Error("Status lookup unavailable");
      return response.json();
    },
  });
}
