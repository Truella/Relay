export function registerActions(actions) {
  const caller = new URL(import.meta.url).searchParams.get("caller");
  for (const [name, field, effect] of [
    ["reserve", "variant", "write"],
    ["cancel", "receiptId", "write"],
    ["lookup", "requestId", "read"],
  ]) {
    actions.register({
      name,
      description: "Synthetic " + name,
      availability: "bridge",
      callerOrigins: [caller],
      effect,
      inputSchema: {
        type: "object",
        properties: { [field]: { type: "string" } },
        required: [field],
      },
      async execute(input, { requestId }) {
        const result = await fetch("/operations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, input, requestId }),
        });
        if (!result.ok)
          throw new Error("Synthetic provider response unavailable");
        return result.json();
      },
    });
  }
}
