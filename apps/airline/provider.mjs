export default {
  id: "airline",
  name: "Relay Air",
  inventory: [
    {
      id: "AB100",
      label: "AB100 · Lagos to Abuja",
      costMinor: 18000000,
      capacity: 2,
      output: {
        arrivalAirport: "ABV",
        arrivalTime: "2027-01-05T10:00:00+01:00",
      },
    },
    {
      id: "AB200",
      label: "AB200 · Lagos to Abuja · non-cancellable",
      costMinor: 17500000,
      capacity: 1,
      cancellable: false,
      output: {
        arrivalAirport: "ABV",
        arrivalTime: "2027-01-05T14:00:00+01:00",
      },
    },
  ],
};
