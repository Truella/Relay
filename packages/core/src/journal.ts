import { Dexie } from "dexie";
import type { Table } from "dexie";
import type {
  StorageCommit,
  WorkflowEvent,
  WorkflowSnapshot,
  WorkflowStorage,
} from "./contracts.js";
import { browserExecutorLock } from "./executor.js";

interface SnapshotRow {
  workflowId: string;
  snapshot: WorkflowSnapshot;
}

export class BrowserJournal implements WorkflowStorage {
  private readonly database: Dexie;
  private readonly snapshots: Table<SnapshotRow, string>;
  private readonly events: Table<WorkflowEvent, string>;
  readonly executor: ReturnType<typeof browserExecutorLock>;

  constructor(name: string) {
    this.executor = browserExecutorLock(name);
    this.database = new Dexie(name);
    this.database
      .version(1)
      .stores({ snapshots: "workflowId", events: "id,workflowId" });
    this.database
      .version(2)
      .stores({ snapshots: "workflowId", events: "id,&[workflowId+sequence]" });
    this.snapshots = this.database.table("snapshots");
    this.events = this.database.table("events");
  }

  async load(workflowId: string): Promise<WorkflowSnapshot | null> {
    const row = await this.snapshots.get(workflowId);
    if (row && row.snapshot.schemaVersion !== 1)
      throw new Error("Unsupported workflow snapshot version");
    return row?.snapshot ?? null;
  }

  async readEvents(workflowId: string): Promise<WorkflowEvent[]> {
    return this.events
      .where("[workflowId+sequence]")
      .between(
        [workflowId, Dexie.minKey],
        [workflowId, Dexie.maxKey],
        true,
        true,
      )
      .toArray();
  }

  async commit(change: StorageCommit): Promise<"committed" | "conflict"> {
    const { snapshot, expectedSequence, events } = change;
    const workflowId = snapshot.plan.id;
    const previous = expectedSequence ?? 0;
    if (
      !events.length ||
      snapshot.lastSequence !== previous + events.length ||
      events.some(
        (event, offset) =>
          event.workflowId !== workflowId ||
          event.sequence !== previous + offset + 1,
      )
    ) {
      throw new Error(
        "Journal commit requires contiguous events for the workflow",
      );
    }
    return this.database.transaction(
      "rw",
      this.snapshots,
      this.events,
      async () => {
        const current = await this.load(workflowId);
        if ((current?.lastSequence ?? null) !== expectedSequence)
          return "conflict";
        await this.events.bulkAdd(events);
        await this.snapshots.put({ workflowId, snapshot });
        return "committed";
      },
    );
  }

  close(): void {
    this.database.close();
  }
}
