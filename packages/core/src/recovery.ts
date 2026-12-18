import { z } from "zod";

const actionName = z.string().regex(/^[A-Za-z][\w-]{0,79}$/);
const fieldName = z
  .string()
  .regex(/^[A-Za-z_][\w-]*$/)
  .refine((name) => !["__proto__", "constructor", "prototype"].includes(name));
const lookup = z.strictObject({
  operation: actionName,
  lookupField: fieldName,
});
const schema = z.strictObject({
  version: z.literal("0.1"),
  operations: z.record(
    actionName,
    z.strictObject({
      effect: z.literal("write"),
      idempotency: z
        .strictObject({ supported: z.boolean(), keyField: fieldName })
        .optional(),
      verification: lookup.optional(),
      compensation: z
        .strictObject({
          operation: actionName,
          receiptField: fieldName,
          requiresApproval: z.literal(true),
          verification: lookup.optional(),
        })
        .optional(),
    }),
  ),
});

export type RecoveryContract = z.infer<typeof schema>;
export function parseRecoveryContract(value: unknown): RecoveryContract {
  return schema.parse(value);
}
