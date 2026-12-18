import { z } from "zod";

const id = z.string().min(1);
const field = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_-]*$/)
  .refine(
    (value) => !["__proto__", "constructor", "prototype"].includes(value),
    "Reserved field name",
  );
const outputPath = z
  .string()
  .refine(
    (value) => value.split(".").every((part) => field.safeParse(part).success),
    "Expected a dot-separated object field path",
  );
const origin = z.string().refine((value) => {
  const parsed = URL.parse(value);
  return (
    parsed !== null &&
    ["http:", "https:"].includes(parsed.protocol) &&
    parsed.origin === value
  );
}, "Expected an exact HTTP(S) origin");
const minor = z.number().int().nonnegative();
const currency = z.string().regex(/^[A-Z]{3}$/);
const money = z.strictObject({ currency, amountMinor: minor });

export const operationSchema = z.strictObject({
  id,
  providerOrigin: origin,
  action: id,
  dependsOn: z.array(id),
  input: z.record(field, z.json()),
  bindings: z.record(field, z.strictObject({ operationId: id, outputPath })),
  cost: money.optional(),
  recoveryContractVersion: id.optional(),
});

export const workflowPlanSchema = z.strictObject({
  id,
  revision: minor,
  operations: z.array(operationSchema).min(1),
  constraints: z.strictObject({
    currency: currency.optional(),
    budgetMinor: minor.optional(),
    maxConcurrency: z.number().int().positive(),
  }),
});

export type JsonValue = z.infer<ReturnType<typeof z.json>>;
export type JsonObject = Record<string, JsonValue>;
export type Operation = z.infer<typeof operationSchema>;
export type WorkflowPlan = z.infer<typeof workflowPlanSchema>;
export type Money = z.infer<typeof money>;
