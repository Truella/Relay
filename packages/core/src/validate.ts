import { workflowPlanSchema } from "./plan.js";
import type { JsonValue, WorkflowPlan } from "./plan.js";

export type ValueType =
  | "null"
  | "boolean"
  | "integer"
  | "number"
  | "string"
  | "array"
  | "object";

export interface AllowedAction {
  readonly providerOrigin: string;
  readonly action: string;
  readonly input: Readonly<
    Record<string, { type: ValueType; required?: boolean }>
  >;
  /** Guaranteed output field paths and their types, from trusted host configuration. */
  readonly output: Readonly<Record<string, ValueType>>;
}

export interface ValidationIssue {
  path: string;
  message: string;
}

export type PlanValidation =
  | { ok: true; plan: WorkflowPlan }
  | { ok: false; issues: ValidationIssue[] };

export function own<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

export function typeOf(value: JsonValue): ValueType {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (Number.isSafeInteger(value)) return "integer";
  return typeof value as Exclude<ValueType, "null" | "array" | "integer">;
}

export function compatible(source: ValueType, destination: ValueType): boolean {
  return (
    source === destination || (source === "integer" && destination === "number")
  );
}

function hasCycle(plan: WorkflowPlan): boolean {
  const dependents = new Map(
    plan.operations.map(({ id }) => [id, [] as string[]]),
  );
  const remaining = new Map(
    plan.operations.map(({ id, dependsOn }) => [id, dependsOn.length]),
  );
  const ready = plan.operations
    .filter(({ dependsOn }) => !dependsOn.length)
    .map(({ id }) => id);
  for (const operation of plan.operations) {
    for (const dependency of operation.dependsOn)
      dependents.get(dependency)?.push(operation.id);
  }
  let visited = 0;
  for (const id of ready) {
    visited++;
    for (const dependent of dependents.get(id) ?? []) {
      const count = (remaining.get(dependent) ?? 0) - 1;
      remaining.set(dependent, count);
      if (count === 0) ready.push(dependent);
    }
  }
  return visited !== plan.operations.length;
}

export function validatePlan(
  value: unknown,
  allowlist: readonly AllowedAction[],
): PlanValidation {
  const parsed = workflowPlanSchema.safeParse(value);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map(({ path, message }) => ({
        path: path.map(String).join("."),
        message,
      })),
    };
  }

  const plan = parsed.data;
  const issues: ValidationIssue[] = [];
  const issue = (path: string, message: string) =>
    issues.push({ path, message });
  const operations = new Map(
    plan.operations.map((operation) => [operation.id, operation]),
  );
  const allowed = new Map(
    allowlist.map((entry) => [
      JSON.stringify([entry.providerOrigin, entry.action]),
      entry,
    ]),
  );
  const actionFor = (entry: { providerOrigin: string; action: string }) =>
    allowed.get(JSON.stringify([entry.providerOrigin, entry.action]));
  let graphValid = operations.size === plan.operations.length;
  if (!graphValid) issue("operations", "Duplicate operation IDs");

  let total = 0n;
  const { budgetMinor, currency } = plan.constraints;
  if (budgetMinor !== undefined && !currency)
    issue("constraints.currency", "A budget requires a currency");
  plan.operations.forEach((operation, index) => {
    const path = `operations.${index}`;
    const dependencies = new Set(operation.dependsOn);
    if (dependencies.size !== operation.dependsOn.length) {
      issue(`${path}.dependsOn`, "Duplicate dependency");
      graphValid = false;
    }
    for (const dependency of dependencies) {
      if (!operations.has(dependency)) {
        issue(`${path}.dependsOn`, `Unknown dependency: ${dependency}`);
        graphValid = false;
      }
    }

    const cost = operation.cost;
    if (budgetMinor !== undefined && !cost)
      issue(`${path}.cost`, "A budgeted operation requires an explicit cost");
    if (cost && currency && cost.currency !== currency)
      issue(`${path}.cost.currency`, "Currency differs from plan currency");
    if (cost) total += BigInt(cost.amountMinor);

    const action = actionFor(operation);
    if (!action) {
      issue(`${path}.action`, "Provider origin and action are not allowlisted");
      return;
    }
    for (const [name, input] of Object.entries(operation.input)) {
      const expected = own(action.input, name);
      if (!expected || !compatible(typeOf(input), expected.type)) {
        issue(`${path}.input.${name}`, "Unexpected input field or type");
      }
    }
    for (const [name, binding] of Object.entries(operation.bindings)) {
      const bindingPath = `${path}.bindings.${name}`;
      if (Object.hasOwn(operation.input, name))
        issue(bindingPath, "Field has both a literal and a binding");
      if (!dependencies.has(binding.operationId))
        issue(bindingPath, "Binding source must be a declared dependency");
      const predecessor = operations.get(binding.operationId);
      const source = predecessor && actionFor(predecessor);
      const output = source && own(source.output, binding.outputPath);
      const destination = own(action.input, name);
      if (!output || !destination || !compatible(output, destination.type)) {
        issue(
          bindingPath,
          "Binding must connect a declared output path to a compatible input",
        );
      }
    }
    for (const [name, input] of Object.entries(action.input)) {
      if (
        input.required &&
        !Object.hasOwn(operation.input, name) &&
        !Object.hasOwn(operation.bindings, name)
      ) {
        issue(`${path}.input.${name}`, "Required input is missing");
      }
    }
  });

  if (graphValid && hasCycle(plan)) issue("operations", "Dependency cycle");
  if (budgetMinor !== undefined && total > BigInt(budgetMinor)) {
    issue("constraints.budgetMinor", "Operation costs exceed budget");
  }
  return issues.length ? { ok: false, issues } : { ok: true, plan };
}
