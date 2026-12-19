const identifier = { type: "string", minLength: 1, maxLength: 160 };
const text = (maxLength) => ({ type: "string", minLength: 1, maxLength });
const object = (properties, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

export const demoScenarios = ["normal", "hotel-failure", "lost-flight"];
export const validDemoId = (id) =>
  typeof id === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id);

export function actionDefinitions(provider) {
  const ride =
    provider === "transport"
      ? {
          arrivalAirport: text(16),
          arrivalTime: text(64),
          hotelAddress: text(200),
          flightProof: text(1500),
          hotelProof: text(1500),
        }
      : {};
  return [
    {
      name: "search_inventory",
      description: "Search available synthetic inventory",
      effect: "read",
      inputSchema: object({ query: text(100) }, []),
    },
    {
      name: "reserve",
      description: "Reserve synthetic inventory on this site",
      effect: "write",
      inputSchema: object({ itemId: identifier, ...ride }),
    },
    {
      name: "get_status",
      description: "Check the status of an original request in this session",
      effect: "read",
      inputSchema: object({ requestId: identifier }),
    },
    {
      name: "cancel",
      description: "Cancel a synthetic reservation in this session",
      effect: "write",
      inputSchema: object({ receiptId: identifier }),
    },
  ];
}

export const recoveryContract = {
  version: "0.1",
  operations: {
    reserve: {
      effect: "write",
      idempotency: { supported: true, keyField: "requestId" },
      verification: { operation: "get_status", lookupField: "requestId" },
      compensation: {
        operation: "cancel",
        receiptField: "receiptId",
        requiresApproval: true,
        verification: { operation: "get_status", lookupField: "requestId" },
      },
    },
  },
};
