const request = {
  type: "object",
  properties: { request: { type: "string", minLength: 1 } },
  required: ["request"],
  additionalProperties: false,
};
function agent(name, description, instructions, tools = []) {
  return {
    name,
    description,
    function: { description, parameters: request },
    instructions,
    tools,
  };
}

export function coordinatorNetwork() {
  return {
    metadata: {
      name: "coordinator",
      description: "Plan and recover synthetic Relay trips.",
    },
    tools: [
      agent(
        "coordinator",
        "Propose a synthetic trip or hotel replacement.",
        "Interpret the request JSON. Use catalog_specialist to evaluate the provided catalog against the goal and budget. Use only supplied catalog item IDs. The host handles all reservations. For task plan return only a JSON object with flightId and hotelId. For task recovery return only a JSON object with itemId, or itemId null if no candidate satisfies the goal. Do not propose tool executions or prices.",
        ["catalog_specialist"],
      ),
      agent(
        "catalog_specialist",
        "Evaluate catalog entries against a trip goal, exclusions, and budget.",
        "Read the supplied catalog and goal. Explain which inventory IDs satisfy the stated preferences and why. Reject entries outside the budget or in the exclusion list. You cannot reserve anything.",
      ),
    ],
  };
}

export function providerNetwork(provider, origin) {
  const catalog = "published_inventory";
  return {
    metadata: {
      name: provider.id,
      description: "Read-only synthetic inventory from " + provider.name,
    },
    tools: [
      agent(
        provider.id,
        "Answer questions about " + provider.name + " synthetic inventory.",
        "Delegate catalog lookup to inventory_specialist. Explain that public listings do not establish availability in a visitor session. Never claim to book a reservation.",
        ["inventory_specialist"],
      ),
      agent(
        "inventory_specialist",
        "Read the public catalog and summarize matching inventory.",
        "Use published_inventory for current published items. Return item IDs and catalog prices. Do not report private reservations or live availability.",
        [catalog],
      ),
      {
        name: catalog,
        description: "Read static public inventory. No visitor data.",
        function: {
          description: "Read the current public inventory catalog.",
          parameters: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
        },
        toolbox: "http_get",
        args: { url: origin + "/public/catalog.json", method: "GET" },
      },
    ],
  };
}

export function publicInventory(provider) {
  return provider.inventory.map(
    ({ id, label, costMinor, output, cancellable }) => ({
      id,
      label,
      costMinor,
      currency: "NGN",
      output,
      cancellable: cancellable !== false,
    }),
  );
}
