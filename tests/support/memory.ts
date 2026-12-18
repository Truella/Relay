import type {
  Adapter,
  Outcome,
  StorageCommit,
  WorkflowSnapshot,
  WorkflowStorage,
} from "@relay/core";

export function memoryAdapter(outcome: Outcome): Adapter {
  const respond = async () => structuredClone(outcome);
  return { dispatch: respond, verify: respond, compensate: respond };
}

export function memoryStorage(): WorkflowStorage {
  const workflows = new Map<string, StorageCommit>();
  return {
    async load(workflowId): Promise<WorkflowSnapshot | null> {
      return structuredClone(workflows.get(workflowId)?.snapshot ?? null);
    },
    async commit(change) {
      const id = change.snapshot.plan.id;
      const current = workflows.get(id);
      if ((current?.snapshot.lastSequence ?? null) !== change.expectedSequence)
        return "conflict";
      workflows.set(
        id,
        structuredClone({
          ...change,
          events: [...(current?.events ?? []), ...change.events],
        }),
      );
      return "committed";
    },
  };
}
