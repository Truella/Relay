export interface ExecutorLock {
  run<T>(workflowId: string, execute: () => Promise<T>): Promise<T>;
}

export class WorkflowBusyError extends Error {
  constructor() {
    super("Another executor is active for this workflow");
    this.name = "WorkflowBusyError";
  }
}

/** Scope executors to an origin and journal name. Fail closed without Web Locks. */
export function browserExecutorLock(journalName: string): ExecutorLock {
  return {
    async run(workflowId, execute) {
      const locks = globalThis.navigator?.locks;
      if (!locks)
        throw new Error("Relay requires Web Locks to execute workflows safely");
      const name = JSON.stringify(["relay", journalName, workflowId]);
      return locks.request(name, { ifAvailable: true }, async (lock) => {
        if (!lock) throw new WorkflowBusyError();
        return execute();
      });
    },
  };
}
